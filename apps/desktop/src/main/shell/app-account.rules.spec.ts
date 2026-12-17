import { BRIDGE_CHANNELS, type PtyExit } from '../../contracts/bridge'
import {
  DANA,
  LEE,
  fakeAccountTabs,
  fakeBridgeHost,
  fakeBrowserFiles,
  fakePersonViews,
} from '../../fakes'
import { followPageAccount } from '../browser/account-tabs'
import { bridgeUnderTest, planFor, until, type BridgeUnderTest } from '../pty/testing'
import { accountReason, createAppAccount } from './app-account'

// The page's one account binding: `app.account` (app@1) sets it; the PTYs and the person's tabs
// all follow it.

const ORIGIN = 'https://app.example.test'
const GRANTS = [
  'q3J9vB0xL2mN7pR4sT6uW8yZ1aC3eG5iK7oQ9dF2hJ4',
  'r4K0wC1yM3nO8qS5tU7vX9zA2bD4fH6jL8pR0eG3iK5',
]
const SIZE = { cols: 80, rows: 24 }
const CREW = 'th_crew'

let t: BridgeUnderTest
afterEach(() => t?.remove())

/** The fake shell with a real PTY bridge over the binding. */
function shell() {
  t = bridgeUnderTest({ plans: Object.fromEntries(GRANTS.map((g) => [g, planFor()])) })
  const host = fakeBridgeHost({ origin: ORIGIN, ptys: t.bridge })
  return { host, page: host.desktop() }
}

describe('app.account is the page’s one account binding', () => {
  it('app.account sets the one binding the tabs read; the page has no session.account', async () => {
    const { host, page } = shell()
    expect(BRIDGE_CHANNELS.appAccount).toMatchObject({
      channel: 'grover:app.account@1',
      capability: 'app@1',
    })
    expect(Object.keys(BRIDGE_CHANNELS).filter((k) => k.startsWith('session'))).toEqual([])
    expect('session' in page).toBe(false)
    expect(host.account.pageAccount.currentAccount()).toEqual({ known: false })
    await page.app.account(DANA)
    expect(host.account.pageAccount.currentAccount()).toEqual({ known: true, account: DANA })
    await page.app.account(LEE)
    expect(host.account.pageAccount.currentAccount()).toEqual({ known: true, account: LEE })
    host.account.dropPage()
    expect(host.account.pageAccount.currentAccount()).toEqual({ known: false })
  })

  it('pty.list answers only the bound account’s PTYs', async () => {
    const { page } = shell()
    await page.app.account(DANA)
    const a = await page.pty.spawn(GRANTS[0] as string, SIZE)
    if (!a.ok) throw new Error('not spawned')
    expect(await page.pty.list()).toEqual([{ ptyId: a.ptyId, session: 'row-7d3e', size: SIZE }])
    await page.app.account(null, 'unauthorized') // the PTY waits for its account
    expect(await page.pty.list()).toEqual([])
    await expect(page.pty.attach(a.ptyId)).rejects.toEqual({ code: 'not_found' })
    await page.app.account(DANA)
    expect(await page.pty.list()).toHaveLength(1)
  })

  it('the page signs in as another account: every PTY of the previous one is killed and list shows none', async () => {
    const { page } = shell()
    const exits: PtyExit[] = []
    page.pty.onExit((e) => exits.push(e))
    await page.app.account(DANA)
    for (const g of GRANTS) await page.pty.spawn(g, SIZE)
    expect(await page.pty.list()).toHaveLength(2)
    await page.app.account(LEE)
    expect(t.ptys.map((p) => p.killed)).toEqual([1, 1])
    await until(() => t.bridge.liveIds().length === 0)
    expect(await page.pty.list()).toEqual([])
    expect(exits).toEqual([]) // Lee's page hears nothing of Dana's PTYs
  })

  it('a sign-out kills them as well', async () => {
    const { page } = shell()
    await page.app.account(DANA)
    await page.pty.spawn(GRANTS[0] as string, SIZE)
    await page.app.account(LEE)
    expect(t.ptys[0]?.killed).toBe(1)
    await page.app.account(LEE)
    await page.pty.spawn(GRANTS[1] as string, SIZE)
    await page.app.account(null) // a plain sign-out
    expect(t.ptys[1]?.killed).toBe(1)
  })

  it('only an exact unauthorized keeps the PTYs; any other reason with a null is a sign-out', async () => {
    expect(accountReason(undefined)).toBeUndefined()
    expect(accountReason('unauthorized')).toBe('unauthorized')
    expect(accountReason('Unauthorized')).toBe('signed_out')
    expect(accountReason('future_reason')).toBe('signed_out')
    const { page } = shell()
    await page.app.account(DANA)
    await page.pty.spawn(GRANTS[0] as string, SIZE)
    await page.app.account(null, 'unauthorized')
    expect(t.ptys[0]?.killed).toBe(0)
    await page.app.account(null, 'future_reason')
    expect(t.ptys[0]?.killed).toBe(1)
  })

  it('the page going leaves the PTYs running and the account unknown', async () => {
    const { host, page } = shell()
    await page.app.account(DANA)
    await page.pty.spawn(GRANTS[0] as string, SIZE)
    host.account.dropPage()
    expect(t.ptys[0]?.killed).toBe(0)
    expect(await page.pty.list()).toEqual([])
  })

  it('person tabs read the same binding app.account sets', async () => {
    const { host, page } = shell()
    const views = fakePersonViews()
    const tabs = fakeAccountTabs(views, fakeBrowserFiles())
    followPageAccount(host.account.pageAccount, tabs)
    await page.app.account(DANA)
    await new Promise((r) => setTimeout(r, 0))
    expect('id' in tabs.open({ threadId: CREW, url: 'docs.example.com' })).toBe(true)
    await page.app.account(LEE)
    await new Promise((r) => setTimeout(r, 0))
    expect(views.made[0]?.destroyed).toBe(true)
    expect(tabs.list(CREW)).toEqual([])
  })

  it('an area this shell lacks answers unsupported, and the binding still holds for the others', async () => {
    const account = createAppAccount([
      {
        account: () => Promise.resolve({ code: 'unsupported' as const }),
        dropPage: () => undefined,
      },
    ])
    expect(await account.set(DANA)).toBeNull()
    expect(account.pageAccount.currentAccount()).toEqual({ known: true, account: DANA })
  })
})
