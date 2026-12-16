import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// Specs only: a Messages-shaped database built per test from schema.sql and invented rows, and
// typedstream blobs built the way Messages lays them out. No real chat.db is ever read or copied.

const APPLE_EPOCH_MS = 978_307_200_000
/** Messages' date: nanoseconds since 2001-01-01 for an ISO time. */
export const appleNs = (iso: string): number => (Date.parse(iso) - APPLE_EPOCH_MS) * 1e6

/** A typedstream NSAttributedString holding `text`, in the layout newer macOS writes. */
export function typedstream(text: string, opts: { mutable?: boolean } = {}): Uint8Array {
  const body = Buffer.from(text, 'utf8')
  const len =
    body.length < 0x80
      ? Buffer.from([body.length])
      : body.length < 0x10000
        ? Buffer.from([0x81, body.length & 0xff, body.length >> 8])
        : Buffer.from([
            0x82,
            body.length & 0xff,
            (body.length >> 8) & 0xff,
            (body.length >> 16) & 0xff,
            0,
          ])
  // A mutable string's class chain names NSMutableString, then its superclass NSString.
  const chain = opts.mutable
    ? [
        Buffer.from('NSMutableString'),
        Buffer.from([0x01, 0x84, 0x84, 0x08]),
        Buffer.from('NSString'),
      ]
    : [Buffer.from('NSString')]
  return Buffer.concat([
    Buffer.from([0x04, 0x0b]),
    Buffer.from('streamtyped'),
    Buffer.from([0x81, 0xe8, 0x03, 0x84, 0x01, 0x40, 0x84, 0x84, 0x84, 0x12]),
    Buffer.from('NSAttributedString'),
    Buffer.from([0x00, 0x84, 0x84, 0x08]),
    Buffer.from('NSObject'),
    Buffer.from([0x00, 0x85, 0x92, 0x84, 0x84, 0x84, opts.mutable ? 0x0f : 0x08]),
    ...chain,
    Buffer.from([0x01, 0x94, 0x84, 0x01, 0x2b]),
    len,
    body,
    Buffer.from([0x86, 0x84, 0x02, 0x69, 0x49, 0x01, 0x01, 0x92, 0x84, 0x84, 0x84, 0x0c]),
    Buffer.from('NSDictionary'),
    Buffer.from([0x00, 0x94, 0x84, 0x01, 0x69, 0x01, 0x86, 0x86, 0x86]),
  ])
}

export interface MessageRow {
  guid: string
  at: string
  text?: string | null
  body?: Uint8Array | null
  fromMe?: boolean
  from?: string
  read?: boolean
  tapback?: number
  itemType?: number
  replyTo?: string
  /** Messages' `error` column: non-zero when it could not deliver (the send's read-back). */
  error?: number
  service?: string
  attachments?: { name?: string; filename?: string; mime?: string; uti?: string; bytes?: number }[]
}

export class FixtureDb {
  readonly dir = mkdtempSync(join(tmpdir(), 'ptx-chatdb-'))
  readonly path = join(this.dir, 'chat.db')
  private readonly db = new DatabaseSync(this.path)
  private handles = new Map<string, number>()

  constructor() {
    this.db.exec(readFileSync(join(__dirname, 'schema.sql'), 'utf8'))
  }

  handle(id: string, service = 'iMessage'): number {
    let rowId = this.handles.get(id)
    if (rowId === undefined) {
      rowId = Number(
        this.db.prepare('INSERT INTO handle (id, service) VALUES (?, ?)').run(id, service)
          .lastInsertRowid,
      )
      this.handles.set(id, rowId)
    }
    return rowId
  }

  chat(c: {
    guid: string
    handles: string[]
    name?: string
    service?: string
    group?: boolean
  }): number {
    const chatId = Number(
      this.db
        .prepare(
          'INSERT INTO chat (guid, style, service_name, chat_identifier, display_name) VALUES (?, ?, ?, ?, ?)',
        )
        .run(
          c.guid,
          c.group ? 43 : 45,
          c.service ?? 'iMessage',
          c.handles[0] ?? c.guid,
          c.name ?? '',
        ).lastInsertRowid,
    )
    for (const h of c.handles)
      this.db
        .prepare('INSERT INTO chat_handle_join VALUES (?, ?)')
        .run(chatId, this.handle(h, c.service ?? 'iMessage'))
    return chatId
  }

  message(chatGuid: string, m: MessageRow): number {
    const chat = this.db.prepare('SELECT ROWID AS r FROM chat WHERE guid = ?').get(chatGuid) as {
      r: number
    }
    const msgId = Number(
      this.db
        .prepare(
          `INSERT INTO message (guid, text, attributedBody, handle_id, date, is_from_me, is_read, associated_message_type,
             item_type, thread_originator_guid, cache_has_attachments, error, service) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          m.guid,
          m.text ?? null,
          m.body ?? null,
          m.fromMe || !m.from ? 0 : this.handle(m.from),
          appleNs(m.at),
          m.fromMe ? 1 : 0,
          m.read === false ? 0 : 1,
          m.tapback ?? 0,
          m.itemType ?? 0,
          m.replyTo ?? null,
          m.attachments?.length ? 1 : 0,
          m.error ?? 0,
          m.service ?? null,
        ).lastInsertRowid,
    )
    this.db.prepare('INSERT INTO chat_message_join VALUES (?, ?)').run(chat.r, msgId)
    for (const a of m.attachments ?? []) {
      const attId = Number(
        this.db
          .prepare(
            'INSERT INTO attachment (guid, filename, mime_type, uti, transfer_name, total_bytes) VALUES (?, ?, ?, ?, ?, ?)',
          )
          .run(
            `${m.guid}-att`,
            a.filename ?? null,
            a.mime ?? null,
            a.uti ?? null,
            a.name ?? null,
            a.bytes ?? 0,
          ).lastInsertRowid,
      )
      this.db.prepare('INSERT INTO message_attachment_join VALUES (?, ?)').run(msgId, attId)
    }
    return msgId
  }

  /** The database the way specs open it: written, closed and read-only for the reader. */
  close(): string {
    this.db.close()
    return this.path
  }
}

/** The excluded-chats file the Swift shell writes: `{ "chatIds": [...] }`. */
export function excludedFile(dir: string, ids: string[]): string {
  const path = join(dir, 'excluded-chats.json')
  writeFileSync(path, JSON.stringify({ chatIds: ids }))
  return path
}
