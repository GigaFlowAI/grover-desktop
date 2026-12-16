import {
  type ConversationSummary,
  IMESSAGE_LIMITS,
  IMESSAGE_READ_TOOLS,
  type ImessageReadTool,
  type JsonValue,
} from '@grover/device-protocol'
import { z } from 'zod'
import { ExclusionsUnreadable } from './exclusions'
import { conversationLinks } from './links'
import { InvalidCursor, MessagesUnavailable, NoSuchConversation } from './chat-db'
import type { ChatReader, ConversationInfo } from './reader'

/** What a tool shows of a conversation: the shared shape, without the reader's own `group` flag. */
const summaryOf = (c: ConversationInfo): ConversationSummary => ({
  id: c.id,
  name: c.name,
  participants: c.participants,
  service: c.service,
  lastAt: c.lastAt,
  unread: c.unread,
})

// the four read tools. Each is
// annotated read-only (the relay offers only those), validates its input against the same
// strict schema Grover uses (a call above a limit is refused here too), and answers one JSON text
// block with `links` beside its data.

const DESCRIPTIONS: Record<ImessageReadTool, string> = {
  list_conversations: `The person's recent text conversations, newest first: name, participants, service, last message time, unread count. No message text. At most ${IMESSAGE_LIMITS.listConversations}.`,
  read_conversation: `The latest messages of one conversation (oldest first), with sender, time, text and attachment names. When \`olderCursor\` is not null, pass it as \`before\` to get the page before. At most ${IMESSAGE_LIMITS.readConversation}.`,
  search_messages: `Search the person's recent texts for a word or phrase, newest first; optionally in one conversation or since a time. At most ${IMESSAGE_LIMITS.searchMessages}.`,
  changes_since: `Which conversations have new incoming messages since a cursor an earlier answer gave (empty cursor: just get the starting one). Counts only, no text.`,
}

export interface ToolDescriptor {
  name: string
  description: string
  inputSchema: JsonValue
  annotations: { readOnlyHint: true; destructiveHint: false; openWorldHint: false }
}

/** The core's `tools/list`: the four reads, every one read-only. No send tool exists here. */
export function toolList(): ToolDescriptor[] {
  return (Object.keys(IMESSAGE_READ_TOOLS) as ImessageReadTool[]).map((name) => ({
    name,
    description: DESCRIPTIONS[name],
    inputSchema: z.toJSONSchema(IMESSAGE_READ_TOOLS[name], { target: 'draft-7' }) as JsonValue,
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }))
}

export interface ToolResult {
  content: { type: 'text'; text: string }[]
  isError?: true
}
const ok = (value: JsonValue): ToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
})
const refuse = (message: string): ToolResult => ({
  isError: true,
  content: [{ type: 'text', text: message }],
})

/** every way a read cannot happen is words, never a crash. */
function failure(error: unknown): ToolResult {
  if (error instanceof NoSuchConversation) return refuse('No such conversation.')
  if (error instanceof InvalidCursor)
    return refuse(
      'That cursor is not one this tool gave. Leave it out to start from the newest (changes_since: pass an empty cursor).',
    )
  if (error instanceof ExclusionsUnreadable)
    return refuse(
      'Grover cannot read the list of chats it never reads, so it reads no texts right now.',
    )
  if (error instanceof MessagesUnavailable)
    return refuse(
      error.reason === 'needs_full_disk_access'
        ? 'The Grover desktop app does not have Full Disk Access, so it cannot read Messages.'
        : 'Messages has no conversations on this Mac: it is not signed in to iMessage, or Messages in iCloud has not synced.',
    )
  return refuse('Grover could not read your texts just now.')
}

/**
 * `set_exclusions`, Grover's way to keep a chat out of every read (or let one back
 * that it kept out). It is no read tool: `toolList` never lists it and the entry's allow-list does
 * not name it, so no model can call it; Grover's own server asks for it. It only adds to or takes
 * from the same file the menu edits. Ids only, bounded.
 */
const setExclusionsInput = z.strictObject({
  add: z.array(z.string().min(1).max(300)).max(50).default([]),
  remove: z.array(z.string().min(1).max(300)).max(50).default([]),
})

function setExclusions(reader: ChatReader, args: unknown): ToolResult {
  const parsed = setExclusionsInput.safeParse(args ?? {})
  if (!parsed.success) return refuse('Invalid input.')
  try {
    const { added } = reader.editExclusions(parsed.data.add, parsed.data.remove)
    return ok({ added, removed: parsed.data.remove.length })
  } catch {
    return refuse('Grover could not change the list of chats it never reads.')
  }
}

export function callTool(reader: ChatReader, name: string, args: unknown): ToolResult | null {
  if (name === 'set_exclusions') return setExclusions(reader, args)
  if (!Object.hasOwn(IMESSAGE_READ_TOOLS, name)) return null
  const tool = name as ImessageReadTool
  // strict, with the limits; a bad call is refused before any database is opened.
  const parsed = IMESSAGE_READ_TOOLS[tool].safeParse(args ?? {})
  if (!parsed.success)
    return refuse(
      `Invalid input: ${parsed.error.issues
        .map((i) => `${i.path.join('.') || 'input'} ${i.message}`)
        .join('; ')
        .slice(0, 300)}`,
    )
  try {
    switch (tool) {
      case 'list_conversations': {
        const i = parsed.data as z.infer<(typeof IMESSAGE_READ_TOOLS)['list_conversations']>
        const rows = reader.list({
          ...(i.since ? { since: i.since } : {}),
          limit: i.limit ?? IMESSAGE_LIMITS.listConversations,
        })
        const conversations = rows.map(summaryOf)
        return ok({
          conversations,
          links: rows.flatMap((c) =>
            conversationLinks({ ...c, handles: c.participants.map((p) => p.handle) }),
          ),
        } as unknown as JsonValue)
      }
      case 'read_conversation': {
        const i = parsed.data as z.infer<(typeof IMESSAGE_READ_TOOLS)['read_conversation']>
        const {
          conversation: c,
          messages,
          olderCursor,
        } = reader.read({
          conversationId: i.conversationId,
          ...(i.before ? { before: i.before } : {}),
          limit: i.limit ?? IMESSAGE_LIMITS.readConversation,
        })
        const summary = summaryOf(c)
        return ok({
          conversation: summary,
          messages,
          olderCursor,
          links: conversationLinks({ ...c, handles: c.participants.map((p) => p.handle) }),
        } as unknown as JsonValue)
      }
      case 'search_messages': {
        const i = parsed.data as z.infer<(typeof IMESSAGE_READ_TOOLS)['search_messages']>
        const hits = reader.search({
          query: i.query,
          ...(i.conversationId ? { conversationId: i.conversationId } : {}),
          ...(i.since ? { since: i.since } : {}),
          limit: i.limit ?? IMESSAGE_LIMITS.searchMessages,
        })
        const infos = [...new Map(hits.map((h) => [h.conversationId, h.info])).values()]
        return ok({
          hits: hits.map(({ info: _info, ...h }) => h),
          links: infos.flatMap((c) =>
            conversationLinks({ ...c, handles: c.participants.map((p) => p.handle) }),
          ),
        } as unknown as JsonValue)
      }
      case 'changes_since': {
        const i = parsed.data as z.infer<(typeof IMESSAGE_READ_TOOLS)['changes_since']>
        return ok(reader.changes({ cursor: i.cursor }) as unknown as JsonValue)
      }
    }
  } catch (error) {
    return failure(error)
  }
}
