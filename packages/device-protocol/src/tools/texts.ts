import { z } from 'zod'

// the texts device's tools. The four
// read tools' input schemas are strict, with the same limits on both sides: the device refuses a
// call above them, and Grover validates a model's call against the same schemas, so a bad call
// fails before it leaves Grover. The send is not an MCP tool: `tools/list` never lists it and no
// model can name it; only Grover's held-send path (the person's tap) writes its method.
// No `pattern` and no `format` keyword reaches a JSON schema: checks are refinements.

/** the most each read tool returns in one call. */
export const IMESSAGE_LIMITS = {
  listConversations: 30,
  readConversation: 50,
  searchMessages: 20,
} as const

/** A search query's longest accepted length (the core scans a bounded window with it). */
export const IMESSAGE_QUERY_MAX = 200

const isoCheck = z.iso.datetime({ offset: true })
const isoTime = z
  .string()
  .max(40)
  .refine((v) => isoCheck.safeParse(v).success, 'an ISO time')
const conversationId = z.string().min(1).max(300)
/**
 * A page cursor over messages: the `(date, ROWID)` of the message it follows, opaque to the model.
 * Two messages can share a date, so a time alone would skip or repeat them at a page edge.
 */
export const MESSAGE_CURSOR = /^\d{1,19}:\d{1,15}$/
const messageCursor = z
  .string()
  .max(40)
  .refine((v) => MESSAGE_CURSOR.test(v), 'a cursor an earlier answer gave')

export const listConversationsInput = z.strictObject({
  since: isoTime.exactOptional(),
  limit: z.number().int().min(1).max(IMESSAGE_LIMITS.listConversations).exactOptional(),
})
export const readConversationInput = z.strictObject({
  conversationId,
  // The `olderCursor` an earlier answer gave: the page of messages before it.
  before: messageCursor.exactOptional(),
  limit: z.number().int().min(1).max(IMESSAGE_LIMITS.readConversation).exactOptional(),
})
export const searchMessagesInput = z.strictObject({
  query: z.string().trim().min(1).max(IMESSAGE_QUERY_MAX),
  conversationId: conversationId.exactOptional(),
  since: isoTime.exactOptional(),
  limit: z.number().int().min(1).max(IMESSAGE_LIMITS.searchMessages).exactOptional(),
})
export const changesSinceInput = z.strictObject({
  // The cursor an earlier answer gave; an empty one asks for the starting point.
  cursor: z.string().max(40),
})

/** the four read tools, by name, with their inputs (the `texts.read` and `texts.watch` capabilities). */
export const IMESSAGE_READ_TOOLS = {
  list_conversations: listConversationsInput,
  read_conversation: readConversationInput,
  search_messages: searchMessagesInput,
  changes_since: changesSinceInput,
} as const
export type ImessageReadTool = keyof typeof IMESSAGE_READ_TOOLS

/** what the tools answer with (the core builds these; `links` is the link field). */
export interface ConversationSummary {
  id: string
  name: string
  participants: { handle: string; name: string | null }[]
  service: 'iMessage' | 'SMS'
  lastAt: string
  unread: number
}
export interface TextMessage {
  guid: string
  from: { handle: string; name: string | null } | 'me'
  at: string
  text: string
  replyTo: string | null
  attachments: { name: string; type: string; bytes: number }[]
}
export interface ChangesAnswer {
  cursor: string
  changed: { conversationId: string; newCount: number }[]
}

/** what a message reads when its text cannot be decoded. */
export const UNREADABLE_MESSAGE = "[a message Grover can't read]"

// ───────────────────────── the held send (the `texts.send` capability) ─────────────────────────

/** The JSON-RPC method of a send. Only Grover's held-send path writes it; never on an allow-list. */
export const IMESSAGE_SEND_METHOD = 'grover/send_message'

/** The longest text one send carries (a person's text, not a document). */
export const IMESSAGE_SEND_TEXT_MAX = 4000

/** A phone number or an email address; never starting with `-` (it would read as an option). */
const handleCheck = (v: string): boolean => /^[+\w.@][+\w.@-]{2,119}$/.test(v)

/**
 * one conversation (`conversationId`, a chat guid a read gave) or one handle (a new
 * conversation): exactly one. `idempotencyKey` is the confirm's id: the device's
 * ledger sends a key at most once in 24 h, whatever retries, relays or tasks repeat it.
 */
export const imessageSendInput = z
  .strictObject({
    conversationId: z.string().min(1).max(300).exactOptional(),
    handle: z
      .string()
      .max(120)
      .refine(handleCheck, 'a phone number or an email address')
      .exactOptional(),
    text: z.string().min(1).max(IMESSAGE_SEND_TEXT_MAX),
    idempotencyKey: z.string().min(8).max(80),
  })
  .refine(
    (i) => (i.conversationId === undefined) !== (i.handle === undefined),
    'exactly one of conversationId and handle',
  )
export type ImessageSendInput = z.infer<typeof imessageSendInput>

/**
 * how one send ended, as the device says it. `sent` carries the guid read back from
 * `chat.db`; `failed` means Messages never took it (nothing was sent); `undelivered` means Messages
 * kept it but says it could not deliver it (it may still retry: never resent by Grover); `unknown`
 * means it may have gone: Grover never retries it and never cites it.
 */
export const imessageSendOutcome = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('sent'),
    guid: z.string().min(1).max(200),
    at: z.string().max(40),
    service: z.enum(['iMessage', 'SMS']),
  }),
  z.strictObject({
    kind: z.literal('failed'),
    reason: z.enum([
      'not_on_imessage',
      'messages_error',
      'needs_permission',
      'excluded',
      'no_such_conversation',
    ]),
    /** With `needs_permission`: the one the Mac is missing (Automation, or Full Disk Access). */
    permission: z.enum(['automation_messages', 'full_disk_access']).exactOptional(),
  }),
  z.strictObject({ kind: z.literal('undelivered'), guid: z.string().min(1).max(200) }),
  z.strictObject({ kind: z.literal('unknown') }),
])
export type ImessageSendOutcome = z.infer<typeof imessageSendOutcome>

/**
 * The same envelope by generic names: the relay serves any `local` entry that sends and never
 * names one, so it uses these.
 */
export const LOCAL_SEND_METHOD = IMESSAGE_SEND_METHOD
export const localSendOutcome = imessageSendOutcome
export type LocalSendInput = ImessageSendInput
export type LocalSendOutcome = ImessageSendOutcome
