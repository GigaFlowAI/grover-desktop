import { BRIDGE_CHANNELS, type SessionStart } from '../../contracts/bridge'
import {
  DANA,
  LEE,
  fakeAccountTabs,
  fakeBridgeHost,
  fakeBrowserFiles,
  fakePersonViews,
} from '../../fakes'
import { createSessionBridge, type SessionBridgeOptions } from '../session-host/session-bridge'
import { BROWSER_PARTITION } from '../tabs/partitions'
import { followPageAccount } from './account-tabs'

// one account binding, two readers.
// A refused session (a 401: the page names nobody, `unauthorized`) wipes the browser tabs and
// leaves the agent sessions running; only an explicit sign-out or another account ends them.
// Made-up people and chats only.

const ORIGIN = 'https://app.example.test'
const CREW = 'th_crew'
const start: SessionStart = {
  agent: 'fake-agent',
  chat: { id: CREW, name: 'Crew' },
  seed: { chatId: CREW, version: 1, files: [{ path: 'canvas.html', text: '<p>seed</p>' }] },
  size: { cols: 80, rows: 24 },
  mcpUrl: `${ORIGIN}/api/v1/mcp`,
}
const tick = () => new Promise((r) => setTimeout(r, 0))

/**
 * The few SessionHost calls these specs reach, in memory (main/browser/ may not import the session
 * host's packages): sessions that run until stopped.
 */
function fakeHost() {
  const live = new Set<string>()
  let n = 0
  const host = {
    start: () => {
      const sessionId = `s-${++n}`
      live.add(sessionId)
      return Promise.resolve({
        sessionId,
        host: { kind: 'local', label: 'This Mac', remoteInput: false, notices: [] },
      })
    },
    stop: (id: string) => Promise.resolve(void live.delete(id)),
    attach: (id: string) =>
      live.has(id)
        ? Promise.resolve({ id: `a-${++n}`, detach: () => undefined })
        : Promise.reject(new Error('no-session')),
    share: (id: string) =>
      live.has(id)
        ? Promise.resolve({ shared: true, paused: false, nudges: false, ended: false })
        : Promise.reject(new Error('ended')),
  }
  return host as unknown as typeof host & NonNullable<SessionBridgeOptions['host']>
}

async function signedInWithASessionAndATab() {
  const host = fakeHost()
  const sessions = createSessionBridge({ host, origin: ORIGIN })
  const views = fakePersonViews()
  const tabs = fakeAccountTabs(views, fakeBrowserFiles())
  followPageAccount(sessions.pageAccount, tabs)
  await sessions.account(DANA)
  await tick()
  const started = await sessions.start(start)
  if (!('ok' in started) || !started.ok) throw new Error('not started')
  const opened = tabs.open({ threadId: CREW, url: 'bank.example.com' })
  if ('code' in opened) throw new Error(opened.code)
  views.wiped.length = 0
  return { host, sessions, tabs, views, id: started.sessionId }
}

const running = (host: ReturnType<typeof fakeHost>, id: string) =>
  host.share(id).then(
    () => true,
    () => false,
  )

describe('a refused session wipes the tabs and leaves the sessions running', () => {
  it('a 401 (null, unauthorized): the tabs wipe, the session runs on and is Dana’s again when she is back', async () => {
    const { host, sessions, tabs, views, id } = await signedInWithASessionAndATab()
    await sessions.account(null, 'unauthorized')
    await tick()
    expect(sessions.pageAccount.currentAccount()).toEqual({ known: true, account: null })
    expect(views.wiped).toEqual([BROWSER_PARTITION])
    expect(tabs.list(CREW)).toEqual([])
    expect(await running(host, id)).toBe(true)
    expect(await sessions.attach(id)).toEqual({ code: 'not_found' }) // nobody named: no calls
    await sessions.account(DANA)
    expect(await sessions.attach(id)).toMatchObject({ attachmentId: expect.any(String) })
  })
})

describe('only an explicit sign-out or another account ends the sessions', () => {
  it('an explicit sign-out (null, signed_out) ends the session and wipes the tabs', async () => {
    const { host, sessions, views, id } = await signedInWithASessionAndATab()
    await sessions.account(null, 'signed_out')
    await tick()
    expect(await running(host, id)).toBe(false)
    expect(views.wiped).toEqual([BROWSER_PARTITION])
  })

  it('a null with no reason (an older page) is a sign-out, as before', async () => {
    const { host, sessions, id } = await signedInWithASessionAndATab()
    await sessions.account(null)
    expect(await running(host, id)).toBe(false)
  })

  it('a different account ends the session, after a 401 too', async () => {
    const { host, sessions, id } = await signedInWithASessionAndATab()
    await sessions.account(null, 'unauthorized')
    expect(await running(host, id)).toBe(true)
    await sessions.account(LEE)
    expect(await running(host, id)).toBe(false)
  })
})

describe('the hook the tabs read cannot set the account', () => {
  it('pageAccount has no setter, even past the type', () => {
    const sessions = createSessionBridge({ host: null, origin: ORIGIN })
    const hook = sessions.pageAccount as unknown as Record<string, unknown>
    expect(Object.keys(hook).sort()).toEqual(['currentAccount', 'onAccountChange'])
    expect(hook.set).toBeUndefined()
  })
})

describe('a reason this desktop does not know is a sign-out, never a refusal', () => {
  it('account(null) with an unknown reason, through the bridge, ends the session and clears the cell', async () => {
    const { host, sessions, tabs, views, id } = await signedInWithASessionAndATab()
    const bridge = fakeBridgeHost({ sessions })
    const answer = await bridge.invoke(BRIDGE_CHANNELS.sessionAccount.channel, {
      account: null,
      reason: 'future_reason',
    })
    expect(JSON.stringify(answer ?? null)).not.toContain('invalid') // not refused at the boundary
    await tick()
    expect(sessions.pageAccount.currentAccount()).toEqual({ known: true, account: null })
    expect(await running(host, id)).toBe(false)
    expect(views.wiped).toEqual([BROWSER_PARTITION])
    expect(tabs.list(CREW)).toEqual([])
  })

  it('only an exact unauthorized keeps the sessions, through the bridge too', async () => {
    const { host, sessions, id } = await signedInWithASessionAndATab()
    const bridge = fakeBridgeHost({ sessions })
    await bridge.invoke(BRIDGE_CHANNELS.sessionAccount.channel, {
      account: null,
      reason: 'Unauthorized',
    })
    expect(await running(host, id)).toBe(false)
  })
})
