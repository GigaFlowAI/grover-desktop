import {
  DANA,
  fakeBrowserFiles,
  fakePersonViews,
  fakePersonTabsWithStore,
  savedFileFor,
  type FakeBrowserFiles,
} from '../../fakes'
import { accountKeyOf } from './account-tabs'
import {
  MAX_SAVED_PER_CHAT,
  SAVE_WITHIN_MS,
  createBrowserStore,
  parseSavedFile,
  parseSavedTabs,
} from './browser-store'
import { BROWSER_PARTITION } from '../tabs/partitions'

// the saved browser tabs. Made-up chats, pages
// and people only.

const R = { x: 10, y: 10, width: 400, height: 300 }
const CREW = 'th_crew'
const FRONT = 'th_front_desk'

/** The tabs the file holds (under the account's key). */
const tabsIn = (files: FakeBrowserFiles): unknown => {
  const file = JSON.parse(files.text ?? '') as { account: string; tabs: unknown }
  expect(file.account).toBe(accountKeyOf(DANA))
  return file.tabs
}

describe('non-private tabs are saved per chat, Private never', () => {
  it('a change is on disk within 2 s: url and title per chat, in order, nothing else', async () => {
    const files = fakeBrowserFiles()
    const views = fakePersonViews()
    const tabs = await fakePersonTabsWithStore(views, files)
    tabs.open({ threadId: CREW, url: 'docs.example.com' })
    tabs.open({ threadId: CREW, url: 'rotas.example.com' })
    tabs.open({ threadId: FRONT, url: 'menu.example.com' })
    views.made[0]!.page = { ...views.made[0]!.page, title: 'Crew handbook' }
    views.made[0]!.changed()
    expect(tabsIn(files)).toEqual({}) // debounced: only the account, written when it was named
    const before = files.writes
    files.advance(SAVE_WITHIN_MS)
    expect(SAVE_WITHIN_MS).toBeLessThanOrEqual(2000)
    expect(files.writes - before).toBe(1) // one write for the whole burst
    expect(tabsIn(files)).toEqual({
      [CREW]: [
        { url: 'https://docs.example.com/', title: 'Crew handbook' },
        { url: 'https://rotas.example.com/', title: '' },
      ],
      [FRONT]: [{ url: 'https://menu.example.com/', title: '' }],
    })
  })

  it('a Private tab is never written, and is not back after a restart', async () => {
    const files = fakeBrowserFiles()
    const first = await fakePersonTabsWithStore(fakePersonViews(), files)
    first.open({ threadId: CREW, url: 'docs.example.com' })
    first.open({ threadId: CREW, url: 'secret.example.com', private: true })
    files.advance(SAVE_WITHIN_MS)
    expect(files.text).not.toContain('secret.example.com')
    first.dispose()
    expect(files.text).not.toContain('secret.example.com')
    const views = fakePersonViews()
    const second = await fakePersonTabsWithStore(views, files)
    expect(second.list(CREW).map((t) => t.url)).toEqual(['https://docs.example.com/'])
    expect(second.list(CREW).some((t) => t.private)).toBe(false)
  })

  it('a chat whose only tabs are Private leaves no tabs in the file, only the account key', async () => {
    const files = fakeBrowserFiles()
    const tabs = await fakePersonTabsWithStore(fakePersonViews(), files)
    tabs.open({ threadId: CREW, url: 'secret.example.com', private: true })
    files.advance(SAVE_WITHIN_MS)
    expect(tabsIn(files)).toEqual({})
    expect(files.text).not.toContain(DANA) // the key, never the account's id
  })

  it('closing the last tab leaves no tabs in the file; quitting writes what is pending', async () => {
    const files = fakeBrowserFiles()
    const tabs = await fakePersonTabsWithStore(fakePersonViews(), files)
    const r = tabs.open({ threadId: CREW, url: 'docs.example.com' })
    files.advance(SAVE_WITHIN_MS)
    expect(files.text).not.toBeNull()
    if ('code' in r) throw new Error(r.code)
    tabs.close(r.id)
    tabs.open({ threadId: FRONT, url: 'menu.example.com' })
    tabs.dispose() // quit before the timer fires
    expect(tabsIn(files)).toEqual({
      [FRONT]: [{ url: 'https://menu.example.com/', title: '' }],
    })
  })

  it('the file names no partition, in any form', async () => {
    const files = fakeBrowserFiles()
    const tabs = await fakePersonTabsWithStore(fakePersonViews(), files)
    tabs.open({ threadId: CREW, url: 'docs.example.com' })
    tabs.open({ threadId: CREW, url: 'two.example.com', private: true })
    files.advance(SAVE_WITHIN_MS)
    expect(files.text).not.toMatch(/partition|persist:|grover-browser|grover-tab/i)
  })
})

describe('restored tabs come back asleep, in the person profile', () => {
  const saved = savedFileFor(DANA, {
    [CREW]: [{ url: 'https://docs.example.com/', title: 'Crew handbook' }],
    [FRONT]: [{ url: 'https://menu.example.com/', title: 'Menu' }],
  })

  it('no view and no page load until one is shown', async () => {
    const views = fakePersonViews()
    const tabs = await fakePersonTabsWithStore(views, fakeBrowserFiles(saved))
    expect(views.made).toHaveLength(0)
    const [t] = tabs.list(CREW)
    expect(t).toMatchObject({
      title: 'Crew handbook',
      sleeping: true,
      shown: false,
      private: false,
    })
    tabs.show(t!.id, R)
    expect(views.made).toHaveLength(1)
    expect(views.made[0]!.loads).toEqual(['https://docs.example.com/'])
    expect(tabs.list(FRONT)[0]?.sleeping).toBe(true) // the other chat's stays asleep
  })

  it('a file that names a partition is ignored for it: the tab lands in persist:grover-browser-me', async () => {
    const tabs = {
      [CREW]: [
        { url: 'https://docs.example.com/', title: 'x', partition: 'persist:grover-tabs-me' },
      ],
    }
    const text = JSON.stringify({ account: accountKeyOf(DANA), tabs })
    // an unknown field is a malformed file: nothing comes back
    expect(parseSavedFile(text)).toEqual({ account: null, tabs: {} })
    expect(parseSavedTabs(JSON.stringify(tabs))).toEqual({})
    const files = fakeBrowserFiles(text)
    expect((await fakePersonTabsWithStore(fakePersonViews(), files)).list(CREW)).toEqual([])
  })

  it('a bad, wrong-shaped or unsafe file is ignored', () => {
    for (const text of ['', 'not json', '[]', '{"th":"x"}', '{"th":[{"url":1,"title":""}]}']) {
      expect(parseSavedTabs(text)).toEqual({})
      expect(parseSavedFile(text)).toEqual({ account: null, tabs: {} })
    }
    // a file with no account key, or one that isn't a key, is nobody's
    const tabs = { th: [{ url: 'https://ok.example.com/', title: 'c' }] }
    expect(parseSavedFile(JSON.stringify(tabs)).account).toBeNull()
    expect(parseSavedFile(JSON.stringify({ account: DANA, tabs })).account).toBeNull()
    const odd = parseSavedTabs(
      JSON.stringify({
        th: [
          { url: 'javascript:alert(1)', title: 'a' },
          { url: 'file:///etc/hosts', title: 'b' },
          { url: 'https://ok.example.com/', title: 'c' },
        ],
      }),
    )
    expect(odd).toEqual({ th: [{ url: 'https://ok.example.com/', title: 'c' }] })
  })

  it('a hand-edited file cannot bring back more than the chat cap', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      url: `https://site${i}.example.com/`,
      title: '',
    }))
    expect(parseSavedTabs(JSON.stringify({ th: many })).th).toHaveLength(MAX_SAVED_PER_CHAT)
  })

  it('a read that throws is no tabs', () => {
    const store = createBrowserStore({
      files: {
        read: () => {
          throw new Error('denied')
        },
        write: () => undefined,
        remove: () => undefined,
      },
    })
    expect(store.load()).toEqual({ account: null, tabs: {} })
  })

  it('a restored tab was given persist:grover-browser-me when it woke', async () => {
    const views = fakePersonViews()
    const tabs = await fakePersonTabsWithStore(views, fakeBrowserFiles(saved))
    tabs.show(tabs.list(CREW)[0]!.id, R)
    expect(views.made[0]!.partition).toBe(BROWSER_PARTITION)
  })
})

describe('sign-out closes every tab and deletes the file', () => {
  it('views destroyed, Private partitions wiped, the file gone and not written back', async () => {
    const files = fakeBrowserFiles()
    const views = fakePersonViews()
    const tabs = await fakePersonTabsWithStore(views, files)
    const seen: string[] = []
    tabs.onChange((e) => seen.push(e.threadId))
    const a = tabs.open({ threadId: CREW, url: 'docs.example.com' })
    tabs.open({ threadId: FRONT, url: 'two.example.com', private: true })
    if ('code' in a) throw new Error(a.code)
    tabs.show(a.id, R)
    files.advance(SAVE_WITHIN_MS)
    expect(files.text).not.toBeNull()
    seen.length = 0
    views.wiped.length = 0 // the wipe when Dana was first named

    await tabs.account({ known: true, account: null }) // the page signed out
    expect(files.text).toBeNull()
    expect(views.made.every((v) => v.destroyed)).toBe(true)
    expect(views.wiped).toHaveLength(2) // the Private one and the person's browser profile
    expect(views.wiped).toContain(BROWSER_PARTITION)
    expect(views.wiped.some((p) => p !== BROWSER_PARTITION && !p.startsWith('persist:'))).toBe(true)
    expect(tabs.list(CREW)).toEqual([])
    expect(tabs.list(FRONT)).toEqual([])
    expect(seen).toEqual([]) // the page signing out hears nothing more, not even a chat's id
    files.advance(10 * SAVE_WITHIN_MS)
    tabs.dispose()
    expect(files.text).toBeNull() // nothing wrote it back
  })

  it('after sign-out the next person on this computer starts with no tabs', async () => {
    const files = fakeBrowserFiles()
    const tabs = await fakePersonTabsWithStore(fakePersonViews(), files)
    tabs.open({ threadId: CREW, url: 'docs.example.com' })
    files.advance(SAVE_WITHIN_MS)
    await tabs.account({ known: true, account: null })
    expect((await fakePersonTabsWithStore(fakePersonViews(), files)).list(CREW)).toEqual([])
  })
})

describe('a chat that no longer opens drops its entries', () => {
  it('closing a chat’s restored tabs (the strip’s browser.close) leaves the others and the file', async () => {
    const files = fakeBrowserFiles(
      savedFileFor(DANA, {
        [CREW]: [{ url: 'https://docs.example.com/', title: '' }],
        [FRONT]: [{ url: 'https://menu.example.com/', title: '' }],
      }),
    )
    const tabs = await fakePersonTabsWithStore(fakePersonViews(), files)
    for (const t of tabs.list(CREW)) tabs.close(t.id)
    files.advance(SAVE_WITHIN_MS)
    expect(tabsIn(files)).toEqual({
      [FRONT]: [{ url: 'https://menu.example.com/', title: '' }],
    })
  })
})
