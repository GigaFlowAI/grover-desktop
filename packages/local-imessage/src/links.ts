// the link a result carries to its conversation, an
// Open in Messages link: `imessage://<handle>` for a person on iMessage, `sms:<handle>` on SMS. A
// group chat has no address that opens it, so it carries no link and Grover cites it by name
// [unverified on every Mac and iPhone: the real-Mac check opens each kind].

export interface ConversationLink {
  label: string
  href: string
  id: string
}

export interface LinkTarget {
  readonly id: string
  readonly name: string
  readonly service: 'iMessage' | 'SMS'
  readonly handles: readonly string[]
  readonly group: boolean
}

/** A handle's characters allowed in a link: a phone number or an email address, nothing else. */
const SAFE_HANDLE = /^[+\w.@-]{1,120}$/

export function conversationLinks(c: LinkTarget): ConversationLink[] {
  const handle = c.handles[0]
  if (c.group || c.handles.length !== 1 || !handle || !SAFE_HANDLE.test(handle)) return []
  const scheme = c.service === 'SMS' ? 'sms:' : 'imessage://'
  return [
    { label: `Open ${c.name} in Messages`.slice(0, 120), href: `${scheme}${handle}`, id: c.id },
  ]
}
