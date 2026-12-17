import { BRIDGE_CHANNELS } from '../../contracts/bridge'
import {
  DANA,
  LEE,
  fakeAccountTabs,
  fakeBridgeHost,
  fakeBrowserFiles,
  fakePersonViews,
} from '../../fakes'
import { bridgeUnderTest, planFor, type BridgeUnderTest } from '../pty/testing'
import { createAppAccount } from '../shell/app-account'
import { BROWSER_PARTITION } from '../tabs/partitions'
import { followPageAccount } from './account-tabs'

// One account binding, two readers: the person's browser tabs and the PTYs. A refused call (a 401:
// the page names nobody, `unauthorized`) wipes the browser tabs and leaves the PTYs running; only
// an explicit sign-out or another account ends them. Made-up people and chats only.

const ORIGIN = 'https://app.example.test'
const CREW = 'th_crew'
const GRANT = 'q3J9vB0xL2mN7pR4sT6uW8yZ1aC3eG5iK7oQ9dF2hJ4'
const SIZE = { cols: 80, rows: 24 }
const tick = () => new Promise((r) => setTimeout(r, 0))

let t: BridgeUnderTest | null = null
afterEach(() => t?.remove())

async function signedInWithAPtyAndATab() {
  const u = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
  t = u
  const host = fakeBridgeHost({ origin: ORIGIN, ptys: u.bridge })
  const views = fakePersonViews()
  const tabs = fakeAccountTabs(views, fakeBrowserFiles())
  followPageAccount(host.account.pageAccount, tabs)
  const page = host.desktop()
  await page.app.account(DANA)
  await tick()
  const started = await page.pty.spawn(GRANT, SIZE)
  if (!started.ok) throw new Error('not started')
  const opened = tabs.open({ threadId: CREW, url: 'bank.example.com' })
  if ('code' in opened) throw new Error(opened.code)
  views.wiped.length = 0
  return { u, host, page, tabs, views, id: started.ptyId }
}

describe('a refused call wipes the tabs and leaves the PTYs running', () => {
  it('a 401 (null, unauthorized): the tabs wipe, the PTY runs on and is Dana’s again when she is back', async () => {
    const { u, host, page, tabs, views, id } = await signedInWithAPtyAndATab()
    await page.app.account(null, 'unauthorized')
    await tick()
    expect(host.account.pageAccount.currentAccount()).toEqual({ known: true, account: null })
    expect(views.wiped).toEqual([BROWSER_PARTITION])
    expect(tabs.list(CREW)).toEqual([])
    expect(u.ptys[0]?.killed).toBe(0)
    await expect(page.pty.attach(id)).rejects.toEqual({ code: 'not_found' }) // nobody named
    await page.app.account(DANA)
    await expect(page.pty.attach(id)).resolves.toMatchObject({ tail: expect.any(Uint8Array) })
  })
})

describe('only an explicit sign-out or another account ends the PTYs', () => {
  it('an explicit sign-out (null, signed_out) ends the PTY and wipes the tabs', async () => {
    const { u, page, views } = await signedInWithAPtyAndATab()
    await page.app.account(null, 'signed_out')
    await tick()
    expect(u.ptys[0]?.killed).toBe(1)
    expect(views.wiped).toEqual([BROWSER_PARTITION])
  })

  it('a null with no reason is a sign-out', async () => {
    const { u, page } = await signedInWithAPtyAndATab()
    await page.app.account(null)
    expect(u.ptys[0]?.killed).toBe(1)
  })

  it('a different account ends the PTY, after a 401 too', async () => {
    const { u, page } = await signedInWithAPtyAndATab()
    await page.app.account(null, 'unauthorized')
    expect(u.ptys[0]?.killed).toBe(0)
    await page.app.account(LEE)
    expect(u.ptys[0]?.killed).toBe(1)
  })
})

describe('the hook the tabs read cannot set the account', () => {
  it('pageAccount has no setter, even past the type', () => {
    const hook = createAppAccount([]).pageAccount as unknown as Record<string, unknown>
    expect(Object.keys(hook).sort()).toEqual(['currentAccount', 'onAccountChange'])
    expect(hook.set).toBeUndefined()
  })
})

describe('a reason this desktop does not know is a sign-out, never a refusal', () => {
  it('account(null) with an unknown reason, through the bridge, ends the PTY and clears the cell', async () => {
    const { u, host, tabs, views } = await signedInWithAPtyAndATab()
    const answer = await host.invoke(BRIDGE_CHANNELS.appAccount.channel, {
      account: null,
      reason: 'future_reason',
    })
    expect(JSON.stringify(answer ?? null)).not.toContain('invalid') // not refused at the boundary
    await tick()
    expect(host.account.pageAccount.currentAccount()).toEqual({ known: true, account: null })
    expect(u.ptys[0]?.killed).toBe(1)
    expect(views.wiped).toEqual([BROWSER_PARTITION])
    expect(tabs.list(CREW)).toEqual([])
  })

  it('only an exact unauthorized keeps the PTYs, through the bridge too', async () => {
    const { u, host } = await signedInWithAPtyAndATab()
    await host.invoke(BRIDGE_CHANNELS.appAccount.channel, { account: null, reason: 'Unauthorized' })
    expect(u.ptys[0]?.killed).toBe(1)
  })
})
