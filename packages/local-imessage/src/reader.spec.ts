import { chmodSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { UNREADABLE_MESSAGE } from '@grover/device-protocol'
import { ANA, BEN, FAMILY, scene } from './__fixtures__/scene'
import { excludedFile, FixtureDb } from './__fixtures__/chat-db-fixtures'
import { fileExclusions } from './exclusions'
import { fixedNames } from './names'
import { InvalidCursor, MessagesUnavailable, NoSuchConversation } from './chat-db'
import { ChatReader } from './reader'

const noExclusions = { ids: () => new Set<string>() }

describe('the chat.db reader', () => {
  let dir = ''
  let path = ''
  beforeEach(() => {
    const f = scene()
    dir = f.dir
    path = f.close()
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const reader = (names = fixedNames({ '+15550100': 'Ana Lopez', 'mom@example.com': 'Mom' })) =>
    new ChatReader({ dbPath: path, exclusions: noExclusions, names })

  it('the database is opened read-only and a write is refused', () => {
    // The reader's connection is readOnly and query_only; prove a read-only open of this file refuses writes.
    const ro = new DatabaseSync(path, { readOnly: true })
    expect(() => ro.exec("INSERT INTO handle (id) VALUES ('x')")).toThrow()
    ro.close()
    // And the reader never changes the file: a read leaves its content as it was.
    const before = JSON.stringify(
      new DatabaseSync(path, { readOnly: true }).prepare('SELECT COUNT(*) AS n FROM message').get(),
    )
    reader().read({ conversationId: ANA, limit: 5 })
    const after = JSON.stringify(
      new DatabaseSync(path, { readOnly: true }).prepare('SELECT COUNT(*) AS n FROM message').get(),
    )
    expect(after).toBe(before)
  })

  it('a database it cannot open is a typed answer (Full Disk Access), not a crash', () => {
    chmodSync(path, 0o000)
    try {
      expect(() => reader().list({ limit: 5 })).toThrow(MessagesUnavailable)
    } finally {
      chmodSync(path, 0o600)
    }
  })

  it('no chat.db at all is a typed answer', () => {
    const r = new ChatReader({ dbPath: `${dir}/missing.db`, exclusions: noExclusions })
    expect(() => r.list({ limit: 5 })).toThrow(expect.objectContaining({ reason: 'not_signed_in' }))
  })

  it('conversations come newest first with names, handles, service and unread, no bodies', () => {
    const list = reader().list({ limit: 30 })
    expect(list.map((c) => c.id)).toEqual([ANA, FAMILY, BEN, 'iMessage;-;dentist@example.com'])
    const ana = list[0]!
    expect(ana).toMatchObject({
      name: 'Ana Lopez',
      service: 'iMessage',
      unread: 4,
      participants: [{ handle: '+15550100', name: 'Ana Lopez' }],
    })
    expect(list.find((c) => c.id === BEN)).toMatchObject({
      service: 'SMS',
      name: '+15550111',
      unread: 0,
    })
    expect(list.find((c) => c.id === FAMILY)).toMatchObject({
      name: 'Family',
      unread: 2,
      group: true,
    })
    expect(JSON.stringify(list)).not.toContain('Running 10 min late')
  })

  it('since keeps only conversations active after it, and limit bounds the list', () => {
    expect(
      reader()
        .list({ since: '2026-11-29T00:00:00Z', limit: 30 })
        .map((c) => c.id),
    ).toEqual([ANA, FAMILY])
    expect(reader().list({ limit: 1 })).toHaveLength(1)
  })

  it('messages read oldest first, tapbacks and system rows are not messages, replies point to their message', () => {
    const { messages } = reader().read({ conversationId: ANA, limit: 50 })
    expect(messages.map((m) => m.guid)).toEqual(['a1', 'a2', 'a3', 'a5', 'a6', 'a7'])
    expect(messages[1]!.from).toBe('me')
    expect(messages[0]!.from).toEqual({ handle: '+15550100', name: 'Ana Lopez' })
    expect(messages[3]).toMatchObject({ replyTo: 'a3', text: 'at the door' })
    expect(messages[0]!.at).toBe('2026-11-28T09:00:00.000Z')
    const family = reader().read({ conversationId: FAMILY, limit: 50 }).messages
    expect(family.map((m) => m.guid)).toEqual(['f1', 'f2', 'f3'])
    expect(family[1]!.from).toEqual({ handle: '+15550122', name: null })
  })

  it('attributedBody-only messages read, and an undecodable one is the placeholder', () => {
    const { messages } = reader().read({ conversationId: ANA, limit: 50 })
    expect(messages.find((m) => m.guid === 'a3')!.text).toBe('Running 10 min late')
    expect(messages.find((m) => m.guid === 'a7')!.text).toBe(UNREADABLE_MESSAGE)
  })

  it('attachments are a name, a type and a size, never a path or bytes', () => {
    const m = reader()
      .read({ conversationId: ANA, limit: 50 })
      .messages.find((x) => x.guid === 'a6')!
    expect(m.text).toBe('')
    expect(m.attachments).toEqual([
      { name: 'IMG_0042.heic', type: 'image/heic', bytes: 2_345_678 },
      { name: 'contract.pdf', type: 'com.adobe.pdf', bytes: 88_000 },
    ])
    expect(JSON.stringify(m)).not.toContain('/Users/')
    expect(JSON.stringify(m)).not.toContain('Library')
  })

  it('read_conversation returns at most the limit, newest of them, and pages back with the cursor', () => {
    const first = reader().read({ conversationId: ANA, limit: 2 })
    expect(first.messages.map((m) => m.guid)).toEqual(['a6', 'a7'])
    expect(first.olderCursor).toMatch(/^\d+:\d+$/)
    const second = reader().read({ conversationId: ANA, limit: 2, before: first.olderCursor! })
    expect(second.messages.map((m) => m.guid)).toEqual(['a3', 'a5'])
    const third = reader().read({ conversationId: ANA, limit: 2, before: second.olderCursor! })
    expect(third.messages.map((m) => m.guid)).toEqual(['a1', 'a2'])
    expect(third.olderCursor).toBeNull()
    for (const bad of ['x', '9999999999999999999:1'])
      expect(() => reader().read({ conversationId: ANA, limit: 2, before: bad })).toThrow(
        InvalidCursor,
      )
  })

  it('messages that share a date are neither skipped nor repeated across pages', () => {
    const f = new FixtureDb()
    const tie = '2026-11-29T10:00:00.123Z'
    f.chat({ guid: ANA, handles: ['+15550100'] })
    for (const n of [1, 2, 3, 4, 5, 6, 7])
      f.message(ANA, {
        guid: `t${n}`,
        at: n <= 2 ? '2026-11-29T09:00:00Z' : tie,
        text: `m${n}`,
        from: '+15550100',
      })
    const tiePath = f.close()
    try {
      const r = new ChatReader({ dbPath: tiePath, exclusions: noExclusions })
      const seen: string[] = []
      let before: string | undefined
      for (let page = 0; page < 10; page++) {
        const got = r.read({ conversationId: ANA, limit: 2, ...(before ? { before } : {}) })
        seen.unshift(...got.messages.map((m) => m.guid))
        if (got.olderCursor === null) break
        before = got.olderCursor
      }
      expect(seen).toEqual(['t1', 't2', 't3', 't4', 't5', 't6', 't7'])
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  it('a search over many attachment rows returns each message its own attachments (batched read)', () => {
    const f = new FixtureDb()
    f.chat({ guid: ANA, handles: ['+15550100'] })
    for (let n = 0; n < 30; n++)
      f.message(ANA, {
        guid: `p${n}`,
        at: `2026-11-29T10:${String(n).padStart(2, '0')}:00Z`,
        text: 'photo',
        from: '+15550100',
        attachments: [{ name: `p${n}.jpg`, mime: 'image/jpeg', bytes: n }],
      })
    const p = f.close()
    try {
      const r = new ChatReader({ dbPath: p, exclusions: noExclusions })
      const hits = r.search({ query: 'photo', limit: 20 })
      expect(hits).toHaveLength(20)
      expect(hits[0]!.message.attachments).toEqual([
        { name: 'p29.jpg', type: 'image/jpeg', bytes: 29 },
      ])
      expect(hits[19]!.message.attachments).toEqual([
        { name: 'p10.jpg', type: 'image/jpeg', bytes: 10 },
      ])
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  it('search finds text in the column and in attributedBody, case-insensitively, bounded by limit', () => {
    const hits = reader().search({ query: 'LATE', limit: 20 })
    expect(hits.map((h) => h.message.guid)).toEqual(['a3'])
    expect(hits[0]).toMatchObject({ conversationId: ANA, conversationName: 'Ana Lopez' })
    expect(reader().search({ query: 'dinner', conversationId: FAMILY, limit: 20 })).toHaveLength(1)
    expect(reader().search({ query: 'a', limit: 2 })).toHaveLength(2)
    expect(
      reader().search({ query: 'invoice', since: '2026-11-28T00:00:00Z', limit: 5 }),
    ).toHaveLength(0)
    expect(() => reader().search({ query: 'x', conversationId: 'nope', limit: 5 })).toThrow(
      NoSuchConversation,
    )
  })

  it('changes_since counts new incoming messages per conversation; an empty cursor starts', () => {
    const start = reader().changes({ cursor: '' })
    expect(start.changed).toEqual([])
    expect(reader().changes({ cursor: start.cursor }).changed).toEqual([])
    expect(
      reader()
        .changes({ cursor: '0' })
        .changed.find((c) => c.conversationId === ANA),
    ).toEqual({
      conversationId: ANA,
      newCount: 5,
    })
    expect(() => reader().changes({ cursor: '1; DROP TABLE message' })).toThrow()
  })

  it('a chat on the list is absent from the list, reads, search hits and change counts', () => {
    const exclusions = fileExclusions(excludedFile(dir, [ANA]))
    const r = new ChatReader({ dbPath: path, exclusions })
    expect(r.list({ limit: 30 }).map((c) => c.id)).not.toContain(ANA)
    expect(() => r.read({ conversationId: ANA, limit: 5 })).toThrow(NoSuchConversation)
    expect(r.search({ query: 'late', limit: 20 })).toEqual([])
    expect(r.changes({ cursor: '0' }).changed.map((c) => c.conversationId)).not.toContain(ANA)
    // The menu still lists it, flagged, so it can be taken off the list.
    expect(r.chatsForMenu().find((c) => c.id === ANA)).toMatchObject({ excluded: true })
  })
})
