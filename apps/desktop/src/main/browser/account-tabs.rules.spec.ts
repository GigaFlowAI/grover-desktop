import type { BrowserChanged } from '../../contracts/bridge'
import {
  DANA,
  LEE,
  fakeAccountTabs,
  fakeBrowserFiles,
  fakePersonTabsWithStore,
  fakePersonViews,
  savedFileFor,
  type FakeBrowserFiles,
  type FakePersonViews,
} from '../../fakes'
import { createSessionBridge } from '../session-host/session-bridge'
import { BROWSER_PARTITION } from '../tabs/partitions'
import { accountKeyOf, followPageAccount } from './account-tabs'
import { SAVE_WITHIN_MS } from './browser-store'
import { createPersonTabs, type AccountTabs } from './person-tabs'

// the person's browser tabs belong to the
// account the page names through `session.account`, never to whoever holds the session cookie
// next. Made-up chats, pages and people only.

const R = { x: 10, y: 10, width: 400, height: 300 }
const CREW = 'th_crew'
const as = (account: string | null) => ({ known: true as const, account })
const GONE = { known: false as const }

/** Dana signed in, with a tab open in Crew and saved to the file. */
async function danaWithATab(
  views: FakePersonViews = fakePersonViews(),
  files = fakeBrowserFiles(),
) {
  const tabs = await fakePersonTabsWithStore(views, files, DANA)
  const r = tabs.open({ threadId: CREW, url: 'bank.example.com' })
  if ('code' in r) throw new Error(r.code)
  tabs.show(r.id, R)
  files.advance(SAVE_WITHIN_MS)
  views.wiped.length = 0
  return { tabs, views, files, id: r.id }
}

const savedAccount = (files: FakeBrowserFiles): string | null =>
  files.text === null ? null : (JSON.parse(files.text) as { account: string }).account

describe('the tabs belong to the account, not to the cookie', () => {
  it('Dana to Lee with no sign-out in between (no cookie gap) wipes everything', async () => {
    const { tabs, views, files } = await danaWithATab()
    await tabs.account(as(LEE))
    expect(tabs.list(CREW)).toEqual([])
    expect(views.made.every((v) => v.destroyed)).toBe(true)
    expect(views.wiped).toContain(BROWSER_PARTITION) // Dana's sign-ins go with her
    expect(savedAccount(files)).toBe(accountKeyOf(LEE))
    expect(files.text).not.toContain('bank.example.com')
  })

  it('a revoked session (the page cleared the account at its 401) then a new sign-in wipes', async () => {
    const { tabs, views, files } = await danaWithATab()
    await tabs.account(as(null)) // the 401 sent the page to sign in
    expect(views.wiped).toEqual([BROWSER_PARTITION])
    expect(files.text).toBeNull()
    expect(tabs.list(CREW)).toEqual([])
    await tabs.account(as(LEE))
    expect(tabs.list(CREW)).toEqual([])
  })

  it('a page that went without saying (reload onto the sign-in page) and came back as another account wipes', async () => {
    const { tabs, views } = await danaWithATab()
    await tabs.account(GONE)
    expect(views.wiped).toEqual([]) // not knowing is no boundary
    await tabs.account(as(LEE))
    expect(views.wiped).toEqual([BROWSER_PARTITION])
    expect(tabs.list(CREW)).toEqual([])
  })

  it('the same account is kept: a reload (the page went and named Dana again) keeps her tabs and her profile', async () => {
    const { tabs, views, id } = await danaWithATab()
    await tabs.account(GONE)
    expect(tabs.list(CREW)).toEqual([]) // nothing shows while the page hasn't said
    expect(views.made[0]?.placed).toBeNull() // and nothing stays over the next page
    await tabs.account(as(DANA))
    expect(tabs.list(CREW).map((t) => t.id)).toEqual([id])
    expect(views.wiped).toEqual([])
    expect(views.made[0]?.destroyed).toBe(false)
  })

  it('the key is a SHA-256 of the account, never the id itself', () => {
    expect(accountKeyOf(DANA)).toMatch(/^[0-9a-f]{64}$/)
    expect(accountKeyOf(DANA)).not.toContain(DANA)
    expect(accountKeyOf(DANA)).not.toBe(accountKeyOf(LEE))
  })
})

describe('at start nothing comes back until the account matches', () => {
  const saved = savedFileFor(DANA, {
    [CREW]: [{ url: 'https://bank.example.com/', title: 'Bank' }],
  })

  it('a restart signed in as the same account restores its tabs and keeps its profile', async () => {
    const views = fakePersonViews()
    const tabs = await fakePersonTabsWithStore(views, fakeBrowserFiles(saved), DANA)
    expect(tabs.list(CREW).map((t) => t.url)).toEqual(['https://bank.example.com/'])
    expect(views.wiped).toEqual([])
  })

  it('a restart signed in as another account wipes the file and the profile', async () => {
    const views = fakePersonViews()
    const files = fakeBrowserFiles(saved)
    const tabs = await fakePersonTabsWithStore(views, files, LEE)
    expect(tabs.list(CREW)).toEqual([])
    expect(views.wiped).toEqual([BROWSER_PARTITION])
    expect(savedAccount(files)).toBe(accountKeyOf(LEE))
  })

  it('a restart onto the signed-out page, or a file with no key, wipes', async () => {
    const out = fakePersonViews()
    const files = fakeBrowserFiles(saved)
    await fakePersonTabsWithStore(out, files, DANA).then((t) => t.dispose())
    const signedOut = fakeAccountTabs(out, files)
    await signedOut.account(as(null))
    expect(out.wiped).toEqual([BROWSER_PARTITION])
    expect(files.text).toBeNull()

    const keyless = fakePersonViews()
    const old = JSON.stringify({ [CREW]: [{ url: 'https://bank.example.com/', title: 'Bank' }] })
    const tabs = await fakePersonTabsWithStore(keyless, fakeBrowserFiles(old), DANA)
    expect(tabs.list(CREW)).toEqual([])
    expect(keyless.wiped).toEqual([BROWSER_PARTITION])
  })

  it('nothing is listed, opened or shown before the page names its account, and the file stays', () => {
    const views = fakePersonViews()
    const files = fakeBrowserFiles(saved)
    const tabs = fakeAccountTabs(views, files)
    expect(tabs.list(CREW)).toEqual([])
    expect(tabs.open({ threadId: CREW, url: 'docs.example.com' })).toEqual({ code: 'busy' })
    expect(tabs.show('btab-0a1b2c3d-0000-4000-8000-000000000001', R)).toEqual({ code: 'not_found' })
    expect(views.made).toEqual([])
    tabs.dispose()
    expect(files.text).toBe(saved) // quitting before the page said leaves the file as it was
  })

  it('while a boundary wipe runs nothing answers', async () => {
    const { tabs, views } = await danaWithATab()
    let release = (): void => undefined
    views.holdWipes = new Promise<void>((r) => (release = r))
    const switching = tabs.account(as(LEE))
    expect(tabs.list(CREW)).toEqual([])
    expect(tabs.open({ threadId: CREW, url: 'docs.example.com' })).toEqual({ code: 'busy' })
    release()
    await switching
    expect('id' in tabs.open({ threadId: CREW, url: 'docs.example.com' })).toBe(true)
  })
})

describe('a wipe that fails part-way leaves nothing behind and is tried again', () => {
  it('a view that throws on close: the file and the profile still go, and the account is not recorded until a retry succeeds', async () => {
    const { tabs, views, files } = await danaWithATab()
    const stuck = views.made[0]!
    stuck.destroy = () => {
      throw new Error('stuck')
    }
    await tabs.account(as(LEE))
    expect(files.text).toBeNull() // the file went first
    expect(views.wiped).toEqual([BROWSER_PARTITION]) // the profile went regardless
    expect(tabs.list(CREW)).toEqual([]) // not recorded: still nothing answers
    expect(savedAccount(files)).toBeNull()
    tabs.list(CREW) // the next call tries again
    await new Promise((r) => setTimeout(r, 0))
    expect(views.wiped).toEqual([BROWSER_PARTITION, BROWSER_PARTITION])
    expect(savedAccount(files)).toBe(accountKeyOf(LEE))
    expect('id' in tabs.open({ threadId: CREW, url: 'docs.example.com' })).toBe(true)
  })

  it('a profile that could not be emptied: retried at the next call, and only then is the account recorded', async () => {
    const { tabs, views, files } = await danaWithATab()
    views.failWipes = 1
    await tabs.account(as(LEE))
    expect(files.text).toBeNull()
    expect(tabs.open({ threadId: CREW, url: 'docs.example.com' })).toEqual({ code: 'busy' })
    await new Promise((r) => setTimeout(r, 0))
    expect(views.wiped).toEqual([BROWSER_PARTITION, BROWSER_PARTITION])
    expect(savedAccount(files)).toBe(accountKeyOf(LEE))
  })
})

describe('a page loads in a partition only after its wipe', () => {
  it('open waits on a pending wipe of its partition', async () => {
    const views = fakePersonViews()
    const tabs = createPersonTabs({
      views,
      placement: {
        viewport: () => ({ width: 1280, height: 800 }),
        zoom: () => 1,
        offset: () => ({ x: 0, y: 0 }),
      },
    })
    let release = (): void => undefined
    views.holdWipes = new Promise<void>((r) => (release = r))
    const wiping = tabs.wipeAll()
    tabs.open({ threadId: CREW, url: 'docs.example.com' })
    expect(views.made[0]?.loads).toEqual([]) // made, not loaded
    release()
    expect(await wiping).toBe(true)
    await new Promise((r) => setTimeout(r, 0))
    expect(views.made[0]?.loads).toEqual(['https://docs.example.com/'])
  })
})

describe('only the account’s own tabs reach the page', () => {
  it('nothing from the old account reaches the page during or after a boundary, not even a chat id', async () => {
    const { tabs, views } = await danaWithATab()
    const heard: BrowserChanged[] = []
    tabs.onChange((e) => heard.push(e))
    let release = (): void => undefined
    views.holdWipes = new Promise<void>((r) => (release = r))
    const switching = tabs.account(as(LEE))
    views.made[0]!.page = { ...views.made[0]!.page, title: 'Dana’s bank' }
    views.made[0]!.changed()
    release()
    await switching
    expect(heard).toEqual([])
  })
})

describe('one account binding, written only by session.account', () => {
  it('the tabs follow session.account and the page going, on a computer with or without a session host', async () => {
    const sessions = createSessionBridge({ host: null, origin: 'https://app.example.com' })
    const views = fakePersonViews()
    const files = fakeBrowserFiles()
    const tabs: AccountTabs = fakeAccountTabs(views, files)
    followPageAccount(sessions.pageAccount, tabs)
    expect(sessions.pageAccount.currentAccount()).toEqual(GONE)
    await sessions.account(DANA) // `unsupported` here, the account still named
    await new Promise((r) => setTimeout(r, 0))
    expect(sessions.pageAccount.currentAccount()).toEqual(as(DANA))
    expect('id' in tabs.open({ threadId: CREW, url: 'docs.example.com' })).toBe(true)
    sessions.dropPage()
    expect(tabs.list(CREW)).toEqual([])
    await sessions.account(LEE)
    await new Promise((r) => setTimeout(r, 0))
    expect(views.made[0]?.destroyed).toBe(true)
    expect(savedAccount(files)).toBe(accountKeyOf(LEE))
  })
})
