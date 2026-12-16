import type { DeviceFailure, JsonValue } from '@grover/device-protocol'
import { guardCall, manifestOf, type ManifestHolder } from './capability-guard'
import { MessagesUnavailable } from './chat-db'
import type { ChatReader } from './reader'
import { handleRpc } from './server'
import { handleSend, type Sender } from './send'

// how the Messages part's launcher talks to the core. One JSON
// object per line on stdin, one per line on stdout; nothing listens on a port.
//
//   in:  { "seq": 1, "kind": "rpc",     "message": <the JSON-RPC message Grover sent> }
//        { "seq": 2, "kind": "control", "op": "chats" }          (the menu's chat list; never a tool)
//        { "seq": 3, "kind": "send",    "message": <a grover/send_message request> }
//        { "seq": 4, "kind": "manifest", "manifest": <the part's manifest> }  (held, not answered)
//   out: { "seq": 1, "answer": <JSON-RPC answer> }               ("answer": null for a notification)
//        { "seq": 2, "chats": [ { "id", "name", "excluded" } ] }
//        { "seq": n, "failure": { "code": "needs_permission", "permission": "full_disk_access" } }
//        { "seq": n, "failure": { "code": "not_sent" } }
//        { "seq": n, "failure": { "code": "device_paused" }, "resend": true }  (nothing ran)
//
// A control line is a different envelope from `rpc`, so nothing Grover sends through the relay can
// reach one. The core never logs: its stderr stays empty.
//
// a send is its own envelope too. The shell writes `send` only for the one JSON-RPC
// method of Grover's confirmed-draft path; an `rpc` line naming that method is "Method not found"
// (the read path cannot send), and a `send` line naming anything else is refused the same way.
//
// before a `tools/call` or a send runs, `handleAnyLine`
// checks its capability against the launcher's latest manifest (`capability-guard.ts`). A refusal
// carries `resend: true`: nothing ran (a refused send was never handed to Messages), and the
// launcher sends the server a fresh manifest.

export type Reply =
  | { seq: number; answer: JsonValue | null; resend?: true }
  | { seq: number; chats: { id: string; name: string; excluded: boolean }[] }
  | { seq: number; failure: DeviceFailure; resend?: true }

/**
 * One reply as one line. JSON leaves U+2028, U+2029 and U+0085 raw, and Swift's line reader splits
 * on them as well as on newlines: a text holding one would cut its own reply in two. They are escaped.
 */
export function encodeReply(reply: Reply): string {
  return JSON.stringify(reply).replace(
    /[\u2028\u2029\u0085]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function handleLine(reader: ChatReader, line: string): Reply | null {
  let input: unknown
  try {
    input = JSON.parse(line)
  } catch {
    return null
  }
  if (!isObject(input) || typeof input['seq'] !== 'number') return null
  const seq = input['seq']
  try {
    if (input['kind'] === 'rpc') return { seq, answer: handleRpc(reader, input['message']) }
    if (input['kind'] === 'control' && input['op'] === 'chats')
      return { seq, chats: reader.chatsForMenu() }
  } catch (error) {
    if (error instanceof MessagesUnavailable && error.reason === 'needs_full_disk_access')
      return { seq, failure: { code: 'needs_permission', permission: 'full_disk_access' } }
    return { seq, failure: { code: 'not_sent' } }
  }
  return { seq, failure: { code: 'not_sent' } }
}

/**
 * One line, a send included: a `send` envelope runs the send (it waits on AppleScript and
 * the read-back), anything else is `handleLine`. A send never throws: its outcome is its answer.
 */
export async function handleAnyLine(
  reader: ChatReader,
  sender: Sender,
  line: string,
  manifest: ManifestHolder,
): Promise<Reply | null> {
  let input: unknown
  try {
    input = JSON.parse(line)
  } catch {
    return null
  }
  if (!isObject(input) || typeof input['seq'] !== 'number') return null
  const seq = input['seq']
  if (input['kind'] === 'manifest') {
    const m = manifestOf(input['manifest'])
    if (m) manifest.set(m)
    return null
  }
  if (input['kind'] === 'rpc' || input['kind'] === 'send') {
    const refused = guardCall(manifest.current(), input['kind'], input['message'])
    if (refused) return { seq, ...refused }
  }
  if (input['kind'] !== 'send') return handleLine(reader, line)
  try {
    return { seq, answer: await handleSend(sender, input['message']) }
  } catch {
    const m = input['message']
    const id =
      isObject(m) && (typeof m['id'] === 'string' || typeof m['id'] === 'number') ? m['id'] : null
    return { seq, answer: { jsonrpc: '2.0', id, result: { kind: 'unknown' } } }
  }
}
