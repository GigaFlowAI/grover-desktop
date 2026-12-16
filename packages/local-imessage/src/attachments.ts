import { basename } from 'node:path'
import type { TextMessage } from '@grover/device-protocol'
import { ATTACHMENTS_PER_MESSAGE, num, type Row, text } from './chat-db'

/**
 * the attachments of a batch of message rows in one query, not one per row: a name,
 * a type and a size each. The file's path and bytes never leave this function.
 */
export function attachmentsOf(
  all: (sql: string, ...params: string[]) => Row[],
  rows: Row[],
): Map<number, TextMessage['attachments']> {
  const ids = rows.filter((r) => num(r['cache_has_attachments']) > 0).map((r) => num(r['ROWID']))
  const byMessage = new Map<number, TextMessage['attachments']>()
  if (ids.length === 0) return byMessage
  const found = all(
    `SELECT j.message_id AS message_id, a.transfer_name, a.filename, a.mime_type, a.uti, a.total_bytes
     FROM message_attachment_join j JOIN attachment a ON a.ROWID = j.attachment_id
     WHERE j.message_id IN (SELECT value FROM json_each(?)) ORDER BY j.message_id, a.ROWID`,
    JSON.stringify(ids),
  )
  for (const a of found) {
    const id = num(a['message_id'])
    const list = byMessage.get(id) ?? []
    if (list.length >= ATTACHMENTS_PER_MESSAGE) continue
    list.push({
      name: text(a['transfer_name']) || basename(text(a['filename'])) || 'attachment',
      type: text(a['mime_type']) || text(a['uti']) || 'unknown',
      bytes: Math.max(0, num(a['total_bytes'])),
    })
    byMessage.set(id, list)
  }
  return byMessage
}
