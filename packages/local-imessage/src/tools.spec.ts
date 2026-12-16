import { rmSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import {
  CAPABILITIES,
  type ConversationSummary,
  IMESSAGE_LIMITS,
  type TextMessage,
  UNREADABLE_MESSAGE,
} from '@grover/device-protocol'
import { ANA, FAMILY, scene } from './__fixtures__/scene'
import { fixedNames } from './names'
import { ChatReader } from './reader'
import { handleRpc } from './server'

/** The MCP SDK's own client, talking to the core's handler in process (what the relay does over the wire). */
class Loopback implements Transport {
  onmessage?: (m: JSONRPCMessage) => void
  start(): Promise<void> {
    return Promise.resolve()
  }
  close(): Promise<void> {
    return Promise.resolve()
  }
  constructor(private readonly reader: ChatReader) {}
  send(message: JSONRPCMessage): Promise<void> {
    const answer = handleRpc(this.reader, message)
    if (answer) queueMicrotask(() => this.onmessage?.(answer as unknown as JSONRPCMessage))
    return Promise.resolve()
  }
}

/** What the tools answer with, for the specs to read. */
interface Out {
  conversations: ConversationSummary[]
  messages: TextMessage[]
  hits: { conversationId: string; message: TextMessage }[]
  links: { label: string; href: string; id: string }[]
  cursor: string
  olderCursor: string | null
  changed: { conversationId: string; newCount: number }[]
}

describe('the four read tools over MCP', () => {
  let dir = ''
  let client: Client
  beforeEach(async () => {
    const f = scene()
    dir = f.dir
    const reader = new ChatReader({
      dbPath: f.close(),
      exclusions: { ids: () => new Set() },
      names: fixedNames({ '+15550100': 'Ana Lopez' }),
    })
    client = new Client({ name: 'test', version: '0' })
    await client.connect(new Loopback(reader))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args })
    const text = (r.content as { text: string }[])[0]!.text
    return { isError: r.isError === true, text, json: JSON.parse(r.isError ? 'null' : text) as Out }
  }

  it('tools/list offers exactly the four read tools, each marked read-only, and no send tool', async () => {
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual(
      ['changes_since', 'list_conversations', 'read_conversation', 'search_messages'].sort(),
    )
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true)
    // every name is a tool of a texts capability in the protocol's catalog.
    const texts = [...CAPABILITIES['texts.read'].tools, ...CAPABILITIES['texts.watch'].tools]
    for (const t of tools) expect(texts).toContain(t.name)
    expect(tools.map((t) => t.name)).not.toContain('send_message')
  })

  it('list_conversations carries no bodies; read_conversation carries messages', async () => {
    const list = await call('list_conversations', {})
    expect(list.json.conversations[0]).toMatchObject({ id: ANA, name: 'Ana Lopez', unread: 4 })
    expect(list.text).not.toContain('Lunch tomorrow')
    expect(list.text).not.toContain('"group"')
    const read = await call('read_conversation', { conversationId: ANA, limit: 3 })
    expect(read.json.messages).toHaveLength(3)
    expect(read.json.messages.at(-1)?.text).toBe(UNREADABLE_MESSAGE)
  })

  it('search_messages and changes_since answer their shapes', async () => {
    const s = await call('search_messages', { query: 'late' })
    expect(s.json.hits[0]).toMatchObject({ conversationId: ANA, message: { guid: 'a3' } })
    expect(s.text).not.toContain('"info"')
    const c = await call('changes_since', { cursor: '' })
    expect(c.json).toEqual({ cursor: expect.stringMatching(/^\d+$/), changed: [] })
    const later = await call('changes_since', { cursor: '0' })
    expect(later.json.changed.length).toBeGreaterThan(0)
    expect(later.text).not.toContain('Lunch')
  })

  it('read_conversation gives olderCursor and the cursor pages back; an old-style time is refused', async () => {
    const first = await call('read_conversation', { conversationId: ANA, limit: 2 })
    expect(first.json.olderCursor).toMatch(/^\d+:\d+$/)
    const next = await call('read_conversation', {
      conversationId: ANA,
      limit: 2,
      before: first.json.olderCursor,
    })
    expect(next.json.messages.map((m) => m.guid)).toEqual(['a3', 'a5'])
    const iso = await call('read_conversation', {
      conversationId: ANA,
      before: '2026-11-29T10:00:00Z',
    })
    expect(iso.isError).toBe(true)
  })

  it('a limit above the tool’s cap, an extra field or a bad shape is refused by the core', async () => {
    for (const [name, args] of [
      ['list_conversations', { limit: IMESSAGE_LIMITS.listConversations + 1 }],
      ['read_conversation', { conversationId: ANA, limit: IMESSAGE_LIMITS.readConversation + 1 }],
      ['search_messages', { query: 'x', limit: IMESSAGE_LIMITS.searchMessages + 1 }],
      ['list_conversations', { limit: 0 }],
      ['list_conversations', { limit: 5, sneaky: true }],
      ['read_conversation', {}],
      ['search_messages', { query: '' }],
      ['read_conversation', { conversationId: ANA, before: 'yesterday' }],
    ] as const) {
      const r = await call(name, args)
      expect(r.isError).toBe(true)
      expect(r.text).toMatch(/^Invalid input/)
    }
    const ok = await call('list_conversations', { limit: IMESSAGE_LIMITS.listConversations })
    expect(ok.isError).toBe(false)
  })

  it('attachments reach Grover as names, types and sizes only', async () => {
    const r = await call('read_conversation', { conversationId: ANA })
    const att = r.json.messages.find((m) => m.guid === 'a6')!.attachments
    expect(att).toEqual([
      { name: 'IMG_0042.heic', type: 'image/heic', bytes: 2_345_678 },
      { name: 'contract.pdf', type: 'com.adobe.pdf', bytes: 88_000 },
    ])
    expect(r.text).not.toMatch(/\/Users\/|Library\/Messages/)
  })

  it('every result carries links to its conversations (a person on iMessage, a group by name)', async () => {
    const list = await call('list_conversations', {})
    const hrefs = list.json.links.map((l) => l.href)
    expect(hrefs).toContain('imessage://+15550100')
    expect(hrefs).toContain('sms:+15550111')
    // A group has no address that opens it: no link, never a made-up one.
    expect(list.json.links.map((l) => l.id)).not.toContain(FAMILY)
    const read = await call('read_conversation', { conversationId: ANA })
    expect(read.json.links).toEqual([
      { label: 'Open Ana Lopez in Messages', href: 'imessage://+15550100', id: ANA },
    ])
    const search = await call('search_messages', { query: 'late' })
    expect(search.json.links[0]?.href).toBe('imessage://+15550100')
  })

  it('an unknown tool and an unknown conversation are refused in words', async () => {
    await expect(client.callTool({ name: 'send_message', arguments: {} })).rejects.toThrow(
      /Unknown tool/,
    )
    const r = await call('read_conversation', { conversationId: 'no-such-chat' })
    expect(r).toMatchObject({ isError: true, text: 'No such conversation.' })
  })
})
