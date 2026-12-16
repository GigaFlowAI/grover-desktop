import { homedir } from 'node:os'
import { join } from 'node:path'
import { MESSAGE_CURSOR } from '@grover/device-protocol'

// Shared by the reader: its limits, its typed refusals, row narrowing and the SQL fragments that
// keep a query to real messages in chats that are not excluded.

export const DEFAULT_DB_PATH = join(homedir(), 'Library', 'Messages', 'chat.db')
/** Rows a search looks through (newest first); what it finds past them is not searched (bounded work). */
export const SEARCH_SCAN_ROWS = 2000
/** One message's text, cut here so a very long one cannot fill a whole answer. */
export const TEXT_MAX = 4000
export const ATTACHMENTS_PER_MESSAGE = 20
export const CHANGED_MAX = 30
const APPLE_EPOCH_MS = 978_307_200_000

/** Why a read could not happen; the core turns each into a typed answer. */
export class MessagesUnavailable extends Error {
  constructor(readonly reason: 'not_signed_in' | 'needs_full_disk_access') {
    super(reason)
    this.name = 'MessagesUnavailable'
  }
}
export class NoSuchConversation extends Error {
  constructor() {
    super('No such conversation')
    this.name = 'NoSuchConversation'
  }
}
export class InvalidCursor extends Error {
  constructor() {
    super('Unknown cursor')
    this.name = 'InvalidCursor'
  }
}

export type Row = Record<string, unknown>
export const num = (v: unknown): number =>
  typeof v === 'bigint' ? Number(v) : typeof v === 'number' ? v : 0
export const text = (v: unknown): string => (typeof v === 'string' ? v : '')
export const bytes = (v: unknown): Uint8Array | null => (v instanceof Uint8Array ? v : null)

/** Messages stores nanoseconds since 2001-01-01 (seconds before macOS 10.13). */
export const appleToIso = (d: number): string =>
  new Date(APPLE_EPOCH_MS + (d > 1e11 ? d / 1e6 : d * 1000)).toISOString()
export const isoToApple = (iso: string): number => (Date.parse(iso) - APPLE_EPOCH_MS) * 1e6

/** A real message: not a system row (a rename, a join) and not a tapback (messages only). */
export const REAL = `m.item_type = 0 AND COALESCE(m.associated_message_type, 0) NOT BETWEEN 2000 AND 3999`
/** One bound parameter: the excluded chat ids as a JSON array, so no list is ever spliced into SQL. */
export const cutText = (s: string): string => {
  const cut = s.slice(0, TEXT_MAX)
  const last = cut.charCodeAt(cut.length - 1)
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut
}

export const NOT_EXCLUDED = `c.guid NOT IN (SELECT value FROM json_each(?))`

const CHAT_COLUMNS = `c.ROWID AS ROWID, c.guid, c.display_name, c.style, c.service_name, c.chat_identifier`
/** list_conversations: params are the excluded ids, since, since, limit. */
export const LIST_SQL = `SELECT ${CHAT_COLUMNS}, MAX(m.date) AS last_date,
  SUM(CASE WHEN m.is_from_me = 0 AND m.is_read = 0 THEN 1 ELSE 0 END) AS unread
  FROM chat c
  JOIN chat_message_join j ON j.chat_id = c.ROWID
  JOIN message m ON m.ROWID = j.message_id
  WHERE ${REAL} AND ${NOT_EXCLUDED}
  GROUP BY c.ROWID
  HAVING (? IS NULL OR MAX(m.date) > ?)
  ORDER BY last_date DESC
  LIMIT ?`
/** The menu's chat list (excluded chats included, flagged by the caller): param is the limit. */
export const MENU_SQL = `SELECT ${CHAT_COLUMNS}, MAX(m.date) AS last_date
  FROM chat c
  JOIN chat_message_join j ON j.chat_id = c.ROWID
  JOIN message m ON m.ROWID = j.message_id
  WHERE ${REAL}
  GROUP BY c.ROWID ORDER BY last_date DESC LIMIT ?`

/** A cursor the schema already shaped, as the pair it names; the date stays a bigint (past 2^53). */
export function parseCursor(cursor: string): { date: bigint; rowId: number } {
  if (!MESSAGE_CURSOR.test(cursor)) throw new InvalidCursor()
  const [date, rowId] = cursor.split(':') as [string, string]
  const at = BigInt(date)
  if (at > 9223372036854775807n) throw new InvalidCursor() // past what SQLite stores
  return { date: at, rowId: Number(rowId) }
}
