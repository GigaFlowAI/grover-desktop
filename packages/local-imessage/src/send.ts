import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
  IMESSAGE_SEND_METHOD,
  imessageSendInput,
  type ImessageSendInput,
  type ImessageSendOutcome,
  type JsonValue,
} from '@grover/device-protocol'
import { appleToIso, bytes, MessagesUnavailable, NoSuchConversation, num, text } from './chat-db'
import { messageText } from './decode'
import { ExclusionsUnreadable } from './exclusions'
import { SUPPORT_DIR } from './support'
import type { ChatReader } from './reader'

// the Messages part's one send. It is not an
// MCP tool (the core's `tools/list` has only the four reads); the launcher reaches it through its
// own `send` envelope (stdio.ts), so the core's read path (`rpc`) can't send. The launcher writes that
// envelope for the relay's `grover/send_message` method: which API code may send that method is the
// API's rule (its read transport refuses it; only the confirmed-draft hold sends it).
//
//   1. The idempotency ledger (a small SQLite file on this Mac, 24 h): a key is claimed before
//      Messages is asked, so a key seen before answers its stored outcome, or `unknown` while it is
//      in flight or after a crash mid-send. A key is sent at most once, whatever repeats it.
//   2. The target is checked (it exists, it is not excluded, `chat.db` is readable: no send that
//      can't be read back), and the newest message row is noted.
//   3. AppleScript sends the text through an injected runner; the text and the target are
//      arguments, never spliced into the script.
//   4. Read-back: the sent row (from me, that conversation, that text, newer than the noted row) is
//      polled for up to 30 s; its guid is the citation. Not found: `unknown`.

/** how long the read-back looks for the sent row. */
export const READ_BACK_MS = 30_000
const POLL_MS = 500
/** How long AppleScript gets (the Automation prompt on a first send waits for the person). */
export const OSASCRIPT_MS = 45_000
/** how long the ledger remembers a key. */
export const LEDGER_MS = 24 * 3600_000

export const DEFAULT_LEDGER_PATH = join(SUPPORT_DIR, 'send-ledger.db')

/** One AppleScript run. Throws `OsascriptError` when it fails or times out. */
export interface Osascript {
  run(script: string, args: readonly string[], timeoutMs: number): Promise<void>
}

export class OsascriptError extends Error {
  constructor(
    /** AppleScript's error number (`-1743` not allowed, `-1728` no such object), or null. */
    readonly code: number | null,
    readonly timedOut = false,
  ) {
    super(`osascript failed${code === null ? '' : ` (${code})`}`)
    this.name = 'OsascriptError'
  }
}

/** The real runner: `/usr/bin/osascript -e <script> <args…>`. Its output is never logged. */
export const nodeOsascript: Osascript = {
  run: (script, args, timeoutMs) =>
    new Promise((resolve, reject) => {
      execFile(
        '/usr/bin/osascript',
        // `--` ends osascript's options: a text starting with `-` is an argument, never script.
        ['-e', script, '--', ...args],
        { timeout: timeoutMs, killSignal: 'SIGKILL' },
        (error, _stdout, stderr) => {
          if (!error) return resolve()
          const killed = (error as { killed?: boolean }).killed === true
          const m = /\((-?\d+)\)\s*$/.exec(String(stderr).trim())
          reject(new OsascriptError(m ? Number(m[1]) : null, killed))
        },
      )
    }),
}

/** the AppleScript. `argv` is (text, target, kind); nothing is spliced into the source. */
export const SEND_SCRIPT = `on run argv
  set theText to item 1 of argv
  set theTarget to item 2 of argv
  tell application "Messages"
    if item 3 of argv is "chat" then
      send theText to chat id theTarget
    else
      send theText to participant theTarget of (1st account whose service type = iMessage)
    end if
  end tell
end run`

/** AppleScript said no before Messages acted: not allowed to control Messages (Automation). */
const NOT_AUTHORIZED = -1743
/** AppleScript could not find the chat or the participant: nothing was sent. */
const NO_SUCH_OBJECT = -1728

type Stored = { state: 'started' } | { state: 'done'; outcome: ImessageSendOutcome }

/** the idempotency ledger. Fails closed: if it can't be opened, nothing is sent. */
export class SendLedger {
  private db: DatabaseSync | null = null

  constructor(
    private readonly path: string = DEFAULT_LEDGER_PATH,
    private readonly now: () => number = Date.now,
  ) {}

  private open(): DatabaseSync {
    if (this.db) return this.db
    mkdirSync(dirname(this.path), { recursive: true })
    const db = new DatabaseSync(this.path)
    db.exec(
      `CREATE TABLE IF NOT EXISTS sends (key TEXT PRIMARY KEY, outcome TEXT, at INTEGER NOT NULL)`,
    )
    this.db = db
    return db
  }

  /** Claims `key` for one send; or what an earlier claim of it stored (null outcome: in flight). */
  claim(key: string): 'claimed' | Stored {
    const db = this.open()
    const at = this.now()
    // Only settled keys are forgotten: one in flight (or left by a crash) stays `unknown` for good,
    // whatever the clock does. Grover never reuses a key (each is one confirm's id).
    db.prepare('DELETE FROM sends WHERE at < ? AND outcome IS NOT NULL').run(at - LEDGER_MS)
    const added = db
      .prepare('INSERT OR IGNORE INTO sends (key, outcome, at) VALUES (?, NULL, ?)')
      .run(key, at)
    if (Number(added.changes) === 1) return 'claimed'
    const row = db.prepare('SELECT outcome FROM sends WHERE key = ?').get(key) as
      { outcome: string | null } | undefined
    if (!row?.outcome) return { state: 'started' }
    return { state: 'done', outcome: JSON.parse(row.outcome) as ImessageSendOutcome }
  }

  finish(key: string, outcome: ImessageSendOutcome): void {
    this.open()
      .prepare('UPDATE sends SET outcome = ? WHERE key = ?')
      .run(JSON.stringify(outcome), key)
  }

  close(): void {
    this.db?.close()
    this.db = null
  }
}

export interface SenderOptions {
  readonly reader: ChatReader
  readonly ledger: SendLedger
  readonly osascript?: Osascript
  readonly readBackMs?: number
  readonly pollMs?: number
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
}

interface Target {
  readonly kind: 'chat' | 'handle'
  readonly id: string
  readonly service: 'iMessage' | 'SMS'
  /** The newest message row before the send: the read-back looks only past it. */
  readonly after: number
}

const failed = (
  reason: Extract<ImessageSendOutcome, { kind: 'failed' }>['reason'],
  permission?: 'automation_messages' | 'full_disk_access',
): ImessageSendOutcome => ({ kind: 'failed', reason, ...(permission ? { permission } : {}) })

/** one send, at most once per idempotency key, read back from `chat.db`. */
export class Sender {
  private readonly osascript: Osascript
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  /** Sends run one at a time, so a read-back can't take another send's row for its own. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly o: SenderOptions) {
    this.osascript = o.osascript ?? nodeOsascript
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    this.now = o.now ?? Date.now
  }

  /** The answer to one send request's params (never throws). */
  async send(params: unknown): Promise<ImessageSendOutcome> {
    const parsed = imessageSendInput.safeParse(params)
    if (!parsed.success) return failed('messages_error')
    const input = parsed.data
    let claim: ReturnType<SendLedger['claim']>
    try {
      claim = this.o.ledger.claim(input.idempotencyKey)
    } catch {
      // No ledger, no send: it could not promise at most once.
      return failed('messages_error')
    }
    // a key seen before is never sent again: its outcome, or `unknown` while it may be going.
    if (claim !== 'claimed') return claim.state === 'done' ? claim.outcome : { kind: 'unknown' }
    const turn = this.queue.then(() => this.once(input))
    this.queue = turn.catch(() => undefined)
    const outcome = await turn.catch((): ImessageSendOutcome => ({ kind: 'unknown' }))
    try {
      this.o.ledger.finish(input.idempotencyKey, outcome)
    } catch {
      // The claim stays: a repeat of this key answers `unknown`, never a second send.
    }
    return outcome
  }

  private async once(input: ImessageSendInput): Promise<ImessageSendOutcome> {
    const t = this.target(input)
    if (!('after' in t)) return t
    try {
      await this.osascript.run(SEND_SCRIPT, [input.text, t.id, t.kind], OSASCRIPT_MS)
    } catch (e) {
      const code = e instanceof OsascriptError && !e.timedOut ? e.code : null
      if (code === NOT_AUTHORIZED) return failed('needs_permission', 'automation_messages')
      if (code === NO_SUCH_OBJECT)
        return failed(t.kind === 'handle' ? 'not_on_imessage' : 'no_such_conversation')
      // Any other failure may have happened after Messages took it: only the read-back can tell.
    }
    return this.readBack(t, input.text)
  }

  /** the conversation exists and isn't excluded, and `chat.db` can be read back. */
  private target(input: ImessageSendInput): Target | ImessageSendOutcome {
    try {
      return this.o.reader.query((db, excluded) => {
        const after = num(one(db, 'SELECT MAX(ROWID) AS r FROM message')?.['r'])
        if (input.conversationId !== undefined) {
          const c = one(
            db,
            `SELECT c.service_name FROM chat c
             WHERE c.guid = ? AND c.guid NOT IN (SELECT value FROM json_each(?))`,
            input.conversationId,
            excluded,
          )
          if (!c) return failed('no_such_conversation')
          const service = text(c['service_name']) === 'SMS' ? 'SMS' : 'iMessage'
          return { kind: 'chat', id: input.conversationId, service, after } as const
        }
        const handle = input.handle as string
        // A one-to-one chat with this handle that the person excluded: Grover never sends there.
        // Matched loosely (Messages normalizes what it stores), so a near match fails closed.
        const hidden = all(
          db,
          `SELECT h.id FROM chat c JOIN chat_handle_join j ON j.chat_id = c.ROWID
           JOIN handle h ON h.ROWID = j.handle_id
           WHERE c.style <> 43 AND c.guid IN (SELECT value FROM json_each(?))`,
          excluded,
        ).some((r) => sameHandle(text(r['id']), handle))
        if (hidden) return failed('excluded')
        return { kind: 'handle', id: handle, service: 'iMessage', after } as const
      })
    } catch (e) {
      if (e instanceof NoSuchConversation) return failed('no_such_conversation')
      if (e instanceof MessagesUnavailable && e.reason === 'needs_full_disk_access')
        return failed('needs_permission', 'full_disk_access')
      if (e instanceof ExclusionsUnreadable) return failed('excluded')
      return failed('messages_error')
    }
  }

  /** the sent row, by its guid; not found in the window: `unknown`. */
  private async readBack(t: Target, sent: string): Promise<ImessageSendOutcome> {
    const until = this.now() + (this.o.readBackMs ?? READ_BACK_MS)
    for (;;) {
      const found = this.findSent(t, sent)
      if (found) return found
      if (this.now() >= until) return { kind: 'unknown' }
      await this.sleep(this.o.pollMs ?? POLL_MS)
    }
  }

  private findSent(t: Target, sent: string): ImessageSendOutcome | null {
    try {
      return this.o.reader.query((db, excluded) => {
        // Never a chat excluded since the check; a handle's chat is any one-to-one chat
        // whose handle matches it as Messages may have normalized it.
        const where =
          t.kind === 'chat'
            ? 'c.guid = ?'
            : `c.style <> 43 AND ? IS NOT NULL AND (SELECT COUNT(*) FROM chat_handle_join x WHERE x.chat_id = c.ROWID) = 1`
        const rows = all(
          db,
          `SELECT m.guid, m.text, m.attributedBody, m.date, m.service, m.error, c.service_name,
             (SELECT h.id FROM chat_handle_join j JOIN handle h ON h.ROWID = j.handle_id
              WHERE j.chat_id = c.ROWID LIMIT 1) AS handle
           FROM message m JOIN chat_message_join cj ON cj.message_id = m.ROWID
           JOIN chat c ON c.ROWID = cj.chat_id
           WHERE m.ROWID > ? AND m.is_from_me = 1 AND m.item_type = 0 AND ${where}
             AND c.guid NOT IN (SELECT value FROM json_each(?))
           ORDER BY m.ROWID ASC LIMIT 50`,
          t.after,
          t.id,
          excluded,
        )
        const row = rows.find(
          (r) =>
            (t.kind === 'chat' || sameHandle(text(r['handle']), t.id)) &&
            messageText({
              text: typeof r['text'] === 'string' ? r['text'] : null,
              attributedBody: bytes(r['attributedBody']),
              hasAttachments: false,
            }).trim() === sent.trim(),
        )
        if (!row) return null
        // Not on iMessage: Messages kept it but says it could not deliver it. It is not
        // "failed" (Messages may still retry it): `undelivered`, never resent by Grover.
        if (num(row['error']) !== 0)
          return { kind: 'undelivered', guid: text(row['guid']) } as const
        const service = (text(row['service']) || text(row['service_name'])) === 'SMS'
        return {
          kind: 'sent',
          guid: text(row['guid']),
          at: appleToIso(num(row['date'])),
          service: service ? 'SMS' : t.service,
        } as const
      })
    } catch {
      return null
    }
  }
}

function all(db: DatabaseSync, sql: string, ...params: SQLInputValue[]) {
  const s = db.prepare(sql)
  s.setReadBigInts(true)
  return s.all(...params)
}
/**
 * Two handles name the same person as Messages stores them: an email case-insensitively, a phone
 * number by its digits (the last 10 when both have that many, so `+1 555…` and `555…` match; a
 * shorter local number of 7 or more digits matches as the other's tail).
 */
export function sameHandle(a: string, b: string): boolean {
  if (a.includes('@') || b.includes('@')) return a.trim().toLowerCase() === b.trim().toLowerCase()
  const da = a.replace(/\D/g, '')
  const db = b.replace(/\D/g, '')
  if (!da || !db) return false
  if (da.length >= 10 && db.length >= 10) return da.slice(-10) === db.slice(-10)
  // A local number written without its country code: the shorter is the longer's tail.
  const [short, long] = da.length <= db.length ? [da, db] : [db, da]
  return short.length >= 7 ? long.endsWith(short) : da === db
}

const one = (db: DatabaseSync, sql: string, ...params: SQLInputValue[]) =>
  all(db, sql, ...params)[0]

/** The JSON-RPC answer to a send request (`result` is the outcome; never an MCP tool result). */
export async function handleSend(sender: Sender, message: unknown): Promise<JsonValue | null> {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) return null
  const m = message as { id?: unknown; method?: unknown; params?: unknown }
  if (typeof m.id !== 'string' && typeof m.id !== 'number') return null
  if (m.method !== IMESSAGE_SEND_METHOD)
    return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }
  const outcome = await sender.send(m.params)
  return { jsonrpc: '2.0', id: m.id, result: outcome as unknown as JsonValue }
}
