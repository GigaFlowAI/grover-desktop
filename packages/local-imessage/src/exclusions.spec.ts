import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ANA, scene } from './__fixtures__/scene'
import { excludedFile } from './__fixtures__/chat-db-fixtures'
import { fileExclusions } from './exclusions'
import { ChatReader } from './reader'
import { handleLine } from './stdio'
import { callTool, toolList } from './tools'

describe('chats Grover never reads', () => {
  let dir = ''
  let path = ''
  beforeEach(() => {
    const f = scene()
    dir = f.dir
    path = f.close()
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const text = (r: ReturnType<typeof callTool>) => r!.content[0]!.text

  it('an excluded chat is in no tool result, and answers like one that does not exist', () => {
    const file = excludedFile(dir, [ANA])
    const reader = new ChatReader({ dbPath: path, exclusions: fileExclusions(file) })
    for (const [name, args] of [
      ['list_conversations', {}],
      ['search_messages', { query: 'late' }],
      ['search_messages', { query: 'door' }],
      ['changes_since', { cursor: '0' }],
    ] as const) {
      const out = text(callTool(reader, name, args))
      expect(out).not.toContain(ANA)
      expect(out).not.toContain('Ana')
      expect(out).not.toContain('late')
    }
    const read = callTool(reader, 'read_conversation', { conversationId: ANA })!
    const unknown = callTool(reader, 'read_conversation', { conversationId: 'iMessage;-;nobody' })!
    expect(read).toEqual(unknown)
  })

  it('the list is read on every call, so a chat added in the menu is honored at once', () => {
    const file = join(dir, 'live.json')
    writeFileSync(file, JSON.stringify({ chatIds: [] }))
    const reader = new ChatReader({ dbPath: path, exclusions: fileExclusions(file) })
    expect(text(callTool(reader, 'list_conversations', {}))).toContain(ANA)
    writeFileSync(file, JSON.stringify({ chatIds: [ANA] }))
    expect(text(callTool(reader, 'list_conversations', {}))).not.toContain(ANA)
  })

  it('no file yet means nothing is excluded', () => {
    const reader = new ChatReader({
      dbPath: path,
      exclusions: fileExclusions(join(dir, 'none.json')),
    })
    expect(text(callTool(reader, 'list_conversations', {}))).toContain(ANA)
  })

  it('an unreadable list fails closed: no text is read at all', () => {
    for (const bad of ['{not json', '{"chatIds": "x"}', '{"chatIds": [1]}', 'null']) {
      const file = join(dir, 'bad.json')
      writeFileSync(file, bad)
      const reader = new ChatReader({ dbPath: path, exclusions: fileExclusions(file) })
      const r = callTool(reader, 'list_conversations', {})!
      expect(r.isError).toBe(true)
      expect(text(r)).not.toContain('Lunch')
      expect(text(r)).not.toContain(ANA)
    }
  })

  it('the menu’s chat list is a control line, not a tool: an rpc cannot reach it', () => {
    const reader = new ChatReader({
      dbPath: path,
      exclusions: fileExclusions(excludedFile(dir, [ANA])),
    })
    const control = handleLine(
      reader,
      JSON.stringify({ seq: 1, kind: 'control', op: 'chats' }),
    ) as {
      chats: { id: string; excluded: boolean }[]
    }
    expect(control.chats.find((c) => c.id === ANA)!.excluded).toBe(true)
    // The same words as a JSON-RPC method are just an unknown method.
    const rpc = handleLine(
      reader,
      JSON.stringify({ seq: 2, kind: 'rpc', message: { jsonrpc: '2.0', id: 1, method: 'chats' } }),
    )
    expect(rpc).toMatchObject({ answer: { error: { code: -32601 } } })
  })
  it('set_exclusions keeps a chat out of every read at once, lets back only what is named, and is no listed tool', () => {
    const file = join(dir, 'excluded-chats.json')
    writeFileSync(file, JSON.stringify({ chatIds: ['menu-chat'] }))
    const reader = new ChatReader({ dbPath: path, exclusions: fileExclusions(file) })
    expect(callTool(reader, 'list_conversations', {})!.content[0]!.text).toContain(ANA)
    const done = callTool(reader, 'set_exclusions', { add: [ANA, 'menu-chat'] })!
    expect(done.isError).toBeUndefined()
    // It says which ids it really added: the menu's own entry is not Grover's.
    expect(JSON.parse(done.content[0]!.text)).toEqual({ added: [ANA], removed: 0 })
    // The menu's own entry is kept; Ana's chat is gone from every read.
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ chatIds: ['menu-chat', ANA] })
    expect(callTool(reader, 'list_conversations', {})!.content[0]!.text).not.toContain(ANA)
    callTool(reader, 'set_exclusions', { remove: [ANA] })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ chatIds: ['menu-chat'] })
    expect(callTool(reader, 'list_conversations', {})!.content[0]!.text).toContain(ANA)
    // Bad input changes nothing; a list that can't be edited refuses; the tool is never listed.
    expect(callTool(reader, 'set_exclusions', { add: [1] })!.isError).toBe(true)
    expect(toolList().map((t) => t.name)).not.toContain('set_exclusions')
    const fixed = new ChatReader({ dbPath: path, exclusions: { ids: () => new Set() } })
    expect(callTool(fixed, 'set_exclusions', { add: [ANA] })!.isError).toBe(true)
  })
})
