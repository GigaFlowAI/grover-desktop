import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SessionStart } from '../../contracts/bridge'
import type { TabEvent } from '../../contracts/tabs'
import { createSessionBridge, type SessionBridgeOptions } from '../session-host/session-bridge'
import { userDataAccountFile, WORK_ACCOUNT_FILE, type WorkAccountFile } from './account-file'
import {
  createAccountedTabs,
  followWorkAccount,
  workAccountKeyOf,
  type AccountedTabs,
} from './account-tabs'
import { FakeHost, FakePanes } from './fake-pane'
import { TabManager } from './manager'
import { HOST_PARTITION } from './partitions'

// the profile
// `persist:grover-tabs-me` belongs to the account the page names through `session.account`. Made-up
// people only.

const DANA = 'p_dana'
const LEE = 'p_lee'
const as = (account: string | null) => ({ known: true as const, account })
const tick = () => new Promise((r) => setTimeout(r, 0))

/** A saved owner in memory. `value` undefined: no file. */
function memoryFile(value?: string | null): WorkAccountFile & { value: string | null | undefined } {
  const f = {
    value,
    read: () => f.value,
    write: (a: string | null) => void (f.value = a),
    remove: () => void (f.value = undefined),
  }
  return f
}

interface Rig {
  readonly tabs: AccountedTabs
  readonly manager: TabManager
  readonly panes: FakePanes
  readonly file: ReturnType<typeof memoryFile>
  readonly wiped: string[]
  readonly events: TabEvent[]
  /** The next wipes wait for `release()`. */
  hold(): () => void
  failWipes: { n: number }
}

function rig(file = memoryFile()): Rig {
  const panes = new FakePanes()
  const manager = new TabManager({
    panes,
    host: new FakeHost(),
    sweepMs: 0,
    downloadsRoot: '/dl',
  })
  const wiped: string[] = []
  const failWipes = { n: 0 }
  let held: Promise<void> | null = null
  const events: TabEvent[] = []
  manager.events((e) => events.push(e))
  const tabs = createAccountedTabs({
    tabs: manager,
    file,
    wipe: async (partition) => {
      wiped.push(partition)
      if (held) await held
      if (failWipes.n > 0) {
        failWipes.n--
        throw new Error('wipe failed')
      }
    },
  })
  return {
    tabs,
    manager,
    panes,
    file,
    wiped,
    events,
    failWipes,
    hold() {
      let release!: () => void
      held = new Promise<void>((r) => (release = r))
      return () => {
        held = null
        release()
      }
    },
  }
}

const openMine = async (tabs: AccountedTabs, url = 'https://shop.test/cart') => {
  const r = await tabs.open({ title: 'Cart', url })
  if (!r.ok) throw new Error(r.code)
  return r.id
}

async function danaWithATab() {
  const r = rig()
  await r.tabs.account(as(DANA))
  const id = await openMine(r.tabs)
  r.wiped.length = 0
  return { ...r, id }
}

describe('the host profile belongs to the account, not to the cookie', () => {
  it('Dana to Lee wipes the profile, closes her tabs', async () => {
    const { tabs, manager, wiped, file, events, id } = await danaWithATab()
    await tabs.account(as(LEE))
    expect(wiped).toEqual([HOST_PARTITION])
    expect(await manager.list()).toEqual([])
    expect(events).toContainEqual({ type: 'closed', id })
    expect(file.value).toBe(workAccountKeyOf(LEE))
  })

  it('the same account keeps the profile: a reload (the page names Dana again) wipes nothing', async () => {
    const { tabs, manager, wiped, id } = await danaWithATab()
    await tabs.account({ known: false }) // the page went: not a boundary
    await tabs.account(as(DANA))
    expect(wiped).toEqual([])
    expect((await manager.list()).map((t) => t.id)).toEqual([id])
  })

  it('a page that went and came back as another account still wipes', async () => {
    const { tabs, wiped } = await danaWithATab()
    await tabs.account({ known: false })
    await tabs.account(as(LEE))
    expect(wiped).toEqual([HOST_PARTITION])
  })

  it('Dana signed out, then Lee: wiped at the sign-out, wiped again for Lee', async () => {
    const { tabs, wiped, file } = await danaWithATab()
    await tabs.account(as(null))
    expect(wiped).toEqual([HOST_PARTITION])
    expect(file.value).toBeNull()
    await tabs.account(as(LEE))
    expect(wiped).toEqual([HOST_PARTITION, HOST_PARTITION]) // never Dana's sign-ins for Lee
  })

  it('an ephemeral tab is not the host profile: it opens at once and a boundary leaves it be', async () => {
    const { tabs, manager, panes } = await danaWithATab()
    const r = await tabs.open({ title: 'P', url: 'https://p.test/', profile: 'ephemeral' })
    expect(r.ok).toBe(true)
    await tabs.account(as(LEE))
    expect((await manager.list()).length).toBe(1)
    expect(panes.made.at(-1)?.options.partition).toMatch(/^grover-tab-/)
  })

  it('the key is a SHA-256 of the account, never the id; the browser tabs’ key is another', () => {
    expect(workAccountKeyOf(DANA)).toMatch(/^[0-9a-f]{64}$/)
    expect(workAccountKeyOf(DANA)).not.toContain(DANA)
    expect(workAccountKeyOf(DANA)).not.toBe(workAccountKeyOf(LEE))
  })
})

describe('at start nothing is kept for another account', () => {
  it('a restart signed in as the same account keeps the profile', async () => {
    const r = rig(memoryFile(workAccountKeyOf(DANA)))
    await r.tabs.account(as(DANA))
    expect(r.wiped).toEqual([])
  })

  it('a restart under another account wipes', async () => {
    const r = rig(memoryFile(workAccountKeyOf(DANA)))
    await r.tabs.account(as(LEE))
    expect(r.wiped).toEqual([HOST_PARTITION])
    expect(r.file.value).toBe(workAccountKeyOf(LEE))
  })

  it('a restart signed out wipes a profile that held someone’s sign-ins', async () => {
    const r = rig(memoryFile(workAccountKeyOf(DANA)))
    await r.tabs.account(as(null))
    expect(r.wiped).toEqual([HOST_PARTITION])
  })

  it('no saved owner (an older install, an unreadable file) wipes once for whoever signs in', async () => {
    const r = rig(memoryFile(undefined))
    await r.tabs.account(as(DANA))
    expect(r.wiped).toEqual([HOST_PARTITION])
    await r.tabs.account({ known: false })
    await r.tabs.account(as(DANA))
    expect(r.wiped).toEqual([HOST_PARTITION]) // and not again for the same account
  })

  it('the page not having said yet is no boundary', async () => {
    const r = rig(memoryFile(workAccountKeyOf(DANA)))
    await r.tabs.account({ known: false })
    expect(r.wiped).toEqual([])
  })

  it('the owner is forgotten before the wipe starts, so a crash mid-wipe wipes again', async () => {
    const f = memoryFile(workAccountKeyOf(DANA))
    const r = rig(f)
    const release = r.hold()
    const p = r.tabs.account(as(LEE))
    await tick()
    expect(f.value).toBeUndefined()
    release()
    await p
    expect(f.value).toBe(workAccountKeyOf(LEE))
  })
})

describe('a work tab does not open or navigate while a wipe is pending', () => {
  it('an open during a boundary waits for the wipe, then opens', async () => {
    const r = rig(memoryFile(workAccountKeyOf(DANA)))
    await r.tabs.account(as(DANA))
    const release = r.hold()
    const switching = r.tabs.account(as(LEE))
    let settled = false
    const opening = r.tabs.open({ title: 'T', url: 'https://t.test/' }).then((x) => {
      settled = true
      return x
    })
    await tick()
    expect(settled).toBe(false)
    expect(r.panes.made).toHaveLength(0) // no view while the wipe runs
    release()
    await switching
    expect((await opening).ok).toBe(true)
    expect(r.wiped).toEqual([HOST_PARTITION])
    expect(r.panes.made).toHaveLength(1)
  })

  it('a wipe that failed is tried again at the next open, which then opens', async () => {
    const r = rig()
    r.failWipes.n = 1
    await r.tabs.account(as(DANA))
    expect(r.file.value).toBeUndefined()
    expect((await r.tabs.open({ title: 'T', url: 'https://t.test/' })).ok).toBe(true)
    expect(r.wiped).toHaveLength(2)
    expect(r.file.value).toBe(workAccountKeyOf(DANA))
  })

  it('a wipe that keeps failing keeps work tabs closed', async () => {
    const r = rig()
    r.failWipes.n = 5
    await r.tabs.account(as(DANA))
    expect(await r.tabs.open({ title: 'T', url: 'https://t.test/' })).toEqual({
      ok: false,
      code: 'busy',
    })
    expect(r.panes.made).toHaveLength(0)
    expect(r.file.value).toBeUndefined() // never recorded as Dana's
  })

  it('a tab that is still opening when the boundary arrives is closed, not left in the old profile', async () => {
    const { tabs, manager } = await danaWithATab()
    const second = openMine(tabs, 'https://b.test/')
    await tabs.account(as(LEE))
    await second.catch(() => undefined)
    expect(await manager.list()).toEqual([])
  })
})

describe('a 401 wipes the host profile and the agent sessions keep running', () => {
  const ORIGIN = 'https://app.example.test'
  const CREW = 'th_crew'
  const start: SessionStart = {
    agent: 'fake-agent',
    chat: { id: CREW, name: 'Crew' },
    seed: { chatId: CREW, version: 1, files: [{ path: 'canvas.html', text: '<p>seed</p>' }] },
    size: { cols: 80, rows: 24 },
    mcpUrl: `${ORIGIN}/api/v1/mcp`,
  }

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
  const running = (host: ReturnType<typeof fakeHost>, id: string) =>
    host.share(id).then(
      () => true,
      () => false,
    )

  async function signedIn() {
    const host = fakeHost()
    const sessions = createSessionBridge({ host, origin: ORIGIN })
    const r = rig()
    followWorkAccount(sessions.pageAccount, r.tabs)
    await sessions.account(DANA)
    await tick()
    const started = await sessions.start(start)
    if (!('ok' in started) || !started.ok) throw new Error('not started')
    await openMine(r.tabs)
    r.wiped.length = 0
    return { host, sessions, r, id: started.sessionId }
  }

  it('a 401 (null, unauthorized): the profile is wiped, the tabs close, the session runs on', async () => {
    const { host, sessions, r, id } = await signedIn()
    await sessions.account(null, 'unauthorized')
    await tick()
    expect(r.wiped).toEqual([HOST_PARTITION])
    expect(await r.manager.list()).toEqual([])
    expect(await running(host, id)).toBe(true)
  })

  it('an explicit sign-out wipes the profile too (and the sessions end, as before)', async () => {
    const { host, sessions, r, id } = await signedIn()
    await sessions.account(null, 'signed_out')
    await tick()
    expect(r.wiped).toEqual([HOST_PARTITION])
    expect(await running(host, id)).toBe(false)
  })

  it('Dana back after a 401 wipes once more: null to Dana is a boundary, the profile starts hers', async () => {
    const { sessions, r } = await signedIn()
    await sessions.account(null, 'unauthorized')
    await tick()
    r.wiped.length = 0
    await sessions.account(DANA)
    await tick()
    expect(r.wiped).toEqual([HOST_PARTITION])
  })

  it('the hook the tabs read has no setter', () => {
    const sessions = createSessionBridge({ host: null, origin: ORIGIN })
    expect((sessions.pageAccount as unknown as Record<string, unknown>).set).toBeUndefined()
  })
})

describe('the saved owner on disk', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'work-account-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('is written for this user only (0600), holds a key and no id, and leaves no .tmp', () => {
    const f = userDataAccountFile(dir)
    f.write(workAccountKeyOf(DANA))
    expect(statSync(join(dir, WORK_ACCOUNT_FILE)).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(dir, WORK_ACCOUNT_FILE), 'utf8')).not.toContain(DANA)
    expect(readdirSync(dir)).toEqual([WORK_ACCOUNT_FILE])
    expect(f.read()).toBe(workAccountKeyOf(DANA))
    f.write(null)
    expect(f.read()).toBeNull()
    f.remove()
    expect(f.read()).toBeUndefined()
    expect(readdirSync(dir)).toEqual([])
  })

  it('a restart on a real file: the same account keeps, another wipes', async () => {
    const first = createAccountedTabs({
      tabs: new TabManager({ panes: new FakePanes(), host: new FakeHost(), sweepMs: 0 }),
      file: userDataAccountFile(dir),
      wipe: () => Promise.resolve(),
    })
    await first.account(as(DANA))
    const wiped: string[] = []
    const mk = () =>
      createAccountedTabs({
        tabs: new TabManager({ panes: new FakePanes(), host: new FakeHost(), sweepMs: 0 }),
        file: userDataAccountFile(dir),
        wipe: (p) => Promise.resolve(void wiped.push(p)),
      })
    await mk().account(as(DANA))
    expect(wiped).toEqual([])
    await mk().account(as(LEE))
    expect(wiped).toEqual([HOST_PARTITION])
  })

  it('an unreadable file counts as no owner', () => {
    const f = userDataAccountFile(dir)
    f.write(workAccountKeyOf(DANA))
    writeFileSync(join(dir, WORK_ACCOUNT_FILE), '{nope')
    expect(f.read()).toBeUndefined()
  })
})
