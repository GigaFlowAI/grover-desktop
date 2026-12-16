import { rmSync } from 'node:fs'
import { scene } from './__fixtures__/scene'
import { fixedNames, handleKey, noNames } from './names'
import { ChatReader } from './reader'
import { encodeReply, handleLine } from './stdio'

describe('the stdio envelope and names', () => {
  let dir = ''
  let path = ''
  beforeEach(() => {
    const f = scene()
    dir = f.dir
    path = f.close()
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const reader = (dbPath = path) => new ChatReader({ dbPath, exclusions: { ids: () => new Set() } })

  it('an rpc line is answered with its JSON-RPC answer; a notification has a null answer', () => {
    const a = handleLine(
      reader(),
      JSON.stringify({
        seq: 3,
        kind: 'rpc',
        message: { jsonrpc: '2.0', id: 9, method: 'tools/list' },
      }),
    )
    expect(a).toMatchObject({ seq: 3, answer: { id: 9, result: { tools: expect.any(Array) } } })
    expect(
      handleLine(
        reader(),
        JSON.stringify({
          seq: 4,
          kind: 'rpc',
          message: { jsonrpc: '2.0', method: 'notifications/initialized' },
        }),
      ),
    ).toEqual({ seq: 4, answer: null })
  })

  it('a reply is one line even when a text holds U+2028, U+2029 or U+0085', () => {
    const line = encodeReply({ seq: 1, answer: { text: 'a\u2028b\u2029c\u0085d\ne' } })
    expect(line).not.toMatch(/[\u2028\u2029\u0085\n]/)
    expect(JSON.parse(line)).toEqual({ seq: 1, answer: { text: 'a\u2028b\u2029c\u0085d\ne' } })
  })

  it('the changes cursor does not move for an excluded chat', () => {
    const all = reader().changes({ cursor: '' }).cursor
    const some = new ChatReader({
      dbPath: path,
      exclusions: {
        ids: () =>
          new Set([
            'iMessage;-;dentist@example.com',
            'iMessage;+;chat-family',
            'SMS;-;+15550111',
            'iMessage;-;+15550100',
          ]),
      },
    })
    expect(some.changes({ cursor: '' }).cursor).toBe('0')
    expect(Number(all)).toBeGreaterThan(0)
  })

  it('garbage lines are ignored and an unknown envelope is not_sent', () => {
    expect(handleLine(reader(), 'not json')).toBeNull()
    expect(handleLine(reader(), JSON.stringify({ kind: 'rpc' }))).toBeNull()
    expect(handleLine(reader(), JSON.stringify({ seq: 1, kind: 'control', op: 'export' }))).toEqual(
      {
        seq: 1,
        failure: { code: 'not_sent' },
      },
    )
  })

  it('without Full Disk Access the menu list is needs_permission', () => {
    // A directory where the database should be: exists, cannot be opened as a database.
    const broken = reader(dir)
    expect(handleLine(broken, JSON.stringify({ seq: 1, kind: 'control', op: 'chats' }))).toEqual({
      seq: 1,
      failure: { code: 'needs_permission', permission: 'full_disk_access' },
    })
  })

  it('names come from the address book on the Mac; without it a handle stays a handle', () => {
    const names = fixedNames({ '+1 555 0100 123': 'Ana', 'Mom@Example.com': 'Mom' })
    expect(names.name('+15550100123')).toBe('Ana')
    expect(names.name('mom@example.com')).toBe('Mom')
    expect(noNames.name('+15550100123')).toBeNull()
    expect(handleKey('+1 (555) 010-0123')).toBe('5550100123')
    const without = new ChatReader({
      dbPath: path,
      exclusions: { ids: () => new Set() },
      names: noNames,
    })
    expect(without.list({ limit: 1 })[0]!.name).toBe('+15550100')
  })
})
