import { accessSync, constants, existsSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
  type ChangesAnswer,
  type ConversationSummary,
  type TextMessage,
} from '@grover/device-protocol'
import {
  appleToIso,
  bytes,
  CHANGED_MAX,
  DEFAULT_DB_PATH,
  InvalidCursor,
  isoToApple,
  parseCursor,
  LIST_SQL,
  MENU_SQL,
  MessagesUnavailable,
  NoSuchConversation,
  NOT_EXCLUDED,
  num,
  REAL,
  type Row,
  SEARCH_SCAN_ROWS,
  text,
  cutText,
  TEXT_MAX,
} from './chat-db'
import { attachmentsOf } from './attachments'
import { messageText } from './decode'
import { ExclusionsUnreadable, type Exclusions } from './exclusions'
import { type NameResolver, noNames } from './names'

// reads of the person's own
// `chat.db`, opened read-only for each call and closed after it. Every query is bounded by the caller's limit; a search
// scans a fixed window of recent rows. Excluded chats are removed in SQL, so no query can return
// one. Nothing here writes, copies or keeps a message.

export interface ReaderOptions {
  readonly dbPath?: string
  readonly exclusions: Exclusions
  readonly names?: NameResolver
}

export interface SearchHit {
  conversationId: string
  conversationName: string
  message: TextMessage
  /** For the link only; the tool does not send it. */
  info: ConversationInfo
}

/** The conversation as the tools show it, plus what a link needs. */
export interface ConversationInfo extends ConversationSummary {
  readonly group: boolean
}

export class ChatReader {
  private readonly path: string
  private readonly names: NameResolver

  constructor(private readonly o: ReaderOptions) {
    this.path = o.dbPath ?? DEFAULT_DB_PATH
    this.names = o.names ?? noNames
  }

  private open(): DatabaseSync {
    if (!existsSync(this.path)) throw new MessagesUnavailable('not_signed_in')
    try {
      accessSync(this.path, constants.R_OK)
    } catch {
      // Full Disk Access denied shows as EPERM on open (TCC), a plain permission error as EACCES.
      throw new MessagesUnavailable('needs_full_disk_access')
    }
    let db: DatabaseSync
    try {
      db = new DatabaseSync(this.path, { readOnly: true })
    } catch {
      throw new MessagesUnavailable('needs_full_disk_access')
    }
    try {
      // even a bug in this file cannot write: the connection refuses writes.
      db.exec('PRAGMA query_only = 1')
    } catch {
      db.close()
      throw new MessagesUnavailable('needs_full_disk_access')
    }
    return db
  }

  private run<T>(fn: (db: DatabaseSync, excluded: string) => T): T {
    // The list first and fail closed: an unreadable list reads nothing.
    const excluded = JSON.stringify([...this.o.exclusions.ids()])
    const db = this.open()
    try {
      return fn(db, excluded)
    } catch (error) {
      if (error instanceof NoSuchConversation || error instanceof InvalidCursor) throw error
      // A table or column this Messages version lacks, or a locked file: not a crash, a typed answer.
      throw new MessagesUnavailable('not_signed_in')
    } finally {
      db.close()
    }
  }

  private all(db: DatabaseSync, sql: string, ...params: SQLInputValue[]): Row[] {
    const statement = db.prepare(sql)
    statement.setReadBigInts(true) // dates are nanoseconds, past 2^53; `num` narrows
    return statement.all(...params)
  }

  private people(db: DatabaseSync, chatRowId: number) {
    return this.all(
      db,
      `SELECT h.id FROM chat_handle_join j JOIN handle h ON h.ROWID = j.handle_id WHERE j.chat_id = ? ORDER BY h.ROWID LIMIT 50`,
      chatRowId,
    ).map((r) => {
      const handle = text(r['id'])
      return { handle, name: this.names.name(handle) }
    })
  }

  private info(db: DatabaseSync, c: Row, lastAt: string, unread: number): ConversationInfo {
    const participants = this.people(db, num(c['ROWID']))
    const group = num(c['style']) === 43 || participants.length > 1
    const label = (p: { handle: string; name: string | null }) => p.name ?? p.handle
    const display = text(c['display_name']).trim()
    const name =
      display ||
      (participants.length > 3
        ? `${participants.slice(0, 3).map(label).join(', ')} and ${participants.length - 3} more`
        : participants.map(label).join(', ')) ||
      text(c['chat_identifier'])
    return {
      id: text(c['guid']),
      name,
      participants,
      service: text(c['service_name']) === 'iMessage' ? 'iMessage' : 'SMS',
      lastAt,
      unread,
      group,
    }
  }

  /** list_conversations: newest first, no bodies. */
  list(i: { since?: string; limit: number }): ConversationInfo[] {
    return this.run((db, excluded) => {
      const since = i.since ? isoToApple(i.since) : null
      const rows = this.all(db, LIST_SQL, excluded, since, since, i.limit)
      return rows.map((r) => this.info(db, r, appleToIso(num(r['last_date'])), num(r['unread'])))
    })
  }

  private conversation(db: DatabaseSync, excluded: string, id: string): Row {
    const c = this.all(
      db,
      `SELECT c.ROWID AS ROWID, c.guid, c.display_name, c.style, c.service_name, c.chat_identifier
       FROM chat c WHERE c.guid = ? AND ${NOT_EXCLUDED}`,
      id,
      excluded,
    )[0]
    // An excluded chat answers exactly as one that does not exist.
    if (!c) throw new NoSuchConversation()
    return c
  }

  private message(r: Row, found: Map<number, TextMessage['attachments']>): TextMessage {
    const attachments = found.get(num(r['ROWID'])) ?? []
    const handle = text(r['handle'])
    const body = messageText({
      text: typeof r['text'] === 'string' ? r['text'] : null,
      attributedBody: bytes(r['attributedBody']),
      hasAttachments: attachments.length > 0,
    })
    return {
      guid: text(r['guid']),
      from:
        num(r['is_from_me']) === 1
          ? 'me'
          : { handle, name: handle ? this.names.name(handle) : null },
      at: appleToIso(num(r['date'])),
      text: body.length > TEXT_MAX ? `${cutText(body)}…` : body,
      replyTo: text(r['thread_originator_guid']) || null,
      attachments,
    }
  }

  private static readonly MESSAGE_COLUMNS = `m.ROWID AS ROWID, m.guid, m.text, m.attributedBody, m.date,
    m.is_from_me, m.thread_originator_guid, m.cache_has_attachments, h.id AS handle`

  /**
   * read_conversation: the latest `limit` messages before the cursor `before`, oldest first.
   * The cursor is the `(date, ROWID)` of a message, compared as a pair, so messages that share a
   * date are neither skipped nor repeated across pages. `olderCursor` is null at the start.
   */
  read(i: { conversationId: string; before?: string; limit: number }): {
    conversation: ConversationInfo
    messages: TextMessage[]
    olderCursor: string | null
  } {
    return this.run((db, excluded) => {
      const c = this.conversation(db, excluded, i.conversationId)
      const at = i.before === undefined ? null : parseCursor(i.before)
      const fetched = this.all(
        db,
        `SELECT ${ChatReader.MESSAGE_COLUMNS}
         FROM message m
         JOIN chat_message_join j ON j.message_id = m.ROWID
         LEFT JOIN handle h ON h.ROWID = m.handle_id
         WHERE j.chat_id = ? AND ${REAL}
           AND (? IS NULL OR m.date < ? OR (m.date = ? AND m.ROWID < ?))
         ORDER BY m.date DESC, m.ROWID DESC
         LIMIT ?`,
        num(c['ROWID']),
        at?.date ?? null,
        at?.date ?? null,
        at?.date ?? null,
        at?.rowId ?? null,
        i.limit + 1, // one more than asked: whether an older page exists
      )
      const rows = fetched.slice(0, i.limit)
      const oldest = rows.at(-1)
      const last = rows[0]
      const found = attachmentsOf((sql, ...p) => this.all(db, sql, ...p), rows)
      return {
        conversation: this.info(db, c, last ? appleToIso(num(last['date'])) : '', 0),
        olderCursor:
          fetched.length > i.limit && oldest
            ? `${String(oldest['date'])}:${num(oldest['ROWID'])}`
            : null,
        messages: rows.reverse().map((r) => this.message(r, found)),
      }
    })
  }

  /**
   * search_messages: newest first, case-insensitive, over the newest SEARCH_SCAN_ROWS messages
   * that fit the filters. The text is decoded in code, not matched in SQL, because newer macOS keeps
   * it only in `attributedBody`.
   */
  search(i: {
    query: string
    conversationId?: string
    since?: string
    limit: number
  }): SearchHit[] {
    return this.run((db, excluded) => {
      const chat = i.conversationId ? this.conversation(db, excluded, i.conversationId) : null
      const since = i.since ? isoToApple(i.since) : null
      const rows = this.all(
        db,
        `SELECT ${ChatReader.MESSAGE_COLUMNS}, c.guid AS chat_guid
         FROM message m
         JOIN chat_message_join j ON j.message_id = m.ROWID
         JOIN chat c ON c.ROWID = j.chat_id
         LEFT JOIN handle h ON h.ROWID = m.handle_id
         WHERE ${REAL} AND ${NOT_EXCLUDED} AND (? IS NULL OR c.ROWID = ?) AND (? IS NULL OR m.date > ?)
         ORDER BY m.date DESC, m.ROWID DESC
         LIMIT ${SEARCH_SCAN_ROWS}`,
        excluded,
        chat ? num(chat['ROWID']) : null,
        chat ? num(chat['ROWID']) : null,
        since,
        since,
      )
      const needle = i.query.toLowerCase()
      const hits: SearchHit[] = []
      const infos = new Map<string, ConversationInfo>()
      const found = attachmentsOf((sql, ...p) => this.all(db, sql, ...p), rows)
      for (const r of rows) {
        if (hits.length >= i.limit) break
        const m = this.message(r, found)
        if (!m.text.toLowerCase().includes(needle)) continue
        const id = text(r['chat_guid'])
        let info = infos.get(id)
        if (info === undefined) {
          info = this.info(db, this.conversation(db, excluded, id), '', 0)
          infos.set(id, info)
        }
        hits.push({ conversationId: id, conversationName: info.name, message: m, info })
      }
      return hits
    })
  }

  /** Grover's exclusions, kept out or let back in; a list that can't be edited refuses. */
  editExclusions(add: readonly string[], remove: readonly string[]): { added: string[] } {
    const list = this.o.exclusions
    if (!list.edit) throw new ExclusionsUnreadable()
    return list.edit(add, remove)
  }

  /** changes_since: counts of new incoming messages per conversation; the cursor is the newest row id. */
  changes(i: { cursor: string }): ChangesAnswer {
    return this.run((db, excluded) => {
      // The newest row among chats that are not excluded: the cursor never moves for an excluded chat.
      const newest = String(
        num(
          this.all(
            db,
            `SELECT MAX(m.ROWID) AS r FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID JOIN chat c ON c.ROWID = j.chat_id WHERE ${NOT_EXCLUDED}`,
            excluded,
          )[0]?.['r'],
        ),
      )
      if (i.cursor === '') return { cursor: newest, changed: [] }
      if (!/^\d{1,15}$/.test(i.cursor)) throw new InvalidCursor()
      const rows = this.all(
        db,
        `SELECT c.guid AS guid, COUNT(*) AS n
         FROM message m
         JOIN chat_message_join j ON j.message_id = m.ROWID
         JOIN chat c ON c.ROWID = j.chat_id
         WHERE m.ROWID > ? AND m.is_from_me = 0 AND ${REAL} AND ${NOT_EXCLUDED}
         GROUP BY c.guid ORDER BY MAX(m.ROWID) DESC LIMIT ${CHANGED_MAX}`,
        Number(i.cursor),
        excluded,
      )
      return {
        cursor: newest,
        changed: rows.map((r) => ({ conversationId: text(r['guid']), newCount: num(r['n']) })),
      }
    })
  }

  /**
   * the send's read-back and target check (`send.ts`), one read-only query on
   * `chat.db` opened as every read opens it; `excluded` is the excluded chat ids as a JSON array.
   */
  query<T>(fn: (db: DatabaseSync, excluded: string) => T): T {
    return this.run(fn)
  }

  /**
   * The shell's own list of chats to pick from (never a tool: the relay cannot reach it). The
   * excluded ones are included, flagged, so the menu can show and remove them.
   */
  chatsForMenu(limit = 200): { id: string; name: string; excluded: boolean }[] {
    const excludedIds = this.o.exclusions.ids()
    const db = this.open()
    try {
      const rows = this.all(db, MENU_SQL, limit)
      return rows.map((r) => {
        const c = this.info(db, r, '', 0)
        return { id: c.id, name: c.name, excluded: excludedIds.has(c.id) }
      })
    } catch {
      throw new MessagesUnavailable('not_signed_in')
    } finally {
      db.close()
    }
  }
}
