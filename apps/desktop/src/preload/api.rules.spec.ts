import { BRIDGE_CHANNELS, BRIDGE_EVENTS, BRIDGE_VERSION } from '../contracts/bridge'
import type { ChannelName } from '../contracts/ipc'
import { fakeBridgeHost } from '../fakes'
import { bridgeUnderTest, planFor, type BridgeUnderTest } from '../main/pty/testing'
import { createClaudeCode, memoryClaudeStore } from '../main/pty/claude-code'
import { buildApi, exposesBridge, parseSetupAreas, type PreloadIo } from './api'

// the page's `window.groverDesktop`, over the shell's own handlers.
const host = fakeBridgeHost()
function api(sender = host.mainFrame) {
  const listeners = new Map<ChannelName, Set<(p: unknown) => void>>()
  const io: PreloadIo = {
    invoke: (c, raw) => host.invoke(c, raw, sender),
    subscribe(c, fn) {
      const set = listeners.get(c) ?? new Set()
      set.add(fn)
      listeners.set(c, set)
      return () => void set.delete(fn)
    },
  }
  return {
    api: buildApi(io, { shell: '1.2.3', platform: 'linux' }),
    emit: (c: ChannelName, p: unknown) => listeners.get(c)?.forEach((l) => l(p)),
  }
}

describe('the preload exposes the bridge only on the Grover origin', () => {
  const O = 'https://app.example.test'
  it('on the origin, in the top frame', () => {
    expect(exposesBridge({ locationOrigin: O, groverOrigin: O, isMainFrame: true })).toBe(true)
  })
  it('not on another origin, in a subframe, the offline page or without an origin', () => {
    expect(
      exposesBridge({
        locationOrigin: 'https://accounts.google.com',
        groverOrigin: O,
        isMainFrame: true,
      }),
    ).toBe(false)
    expect(exposesBridge({ locationOrigin: O, groverOrigin: O, isMainFrame: false })).toBe(false)
    expect(exposesBridge({ locationOrigin: 'null', groverOrigin: O, isMainFrame: true })).toBe(
      false,
    )
    expect(exposesBridge({ locationOrigin: O, groverOrigin: null, isMainFrame: true })).toBe(false)
  })
})

describe('bridge.version, capabilities and supports()', () => {
  it('the page can read the version and ask before it uses a capability', () => {
    const { api: d } = api()
    expect(d.bridge).toEqual({ version: BRIDGE_VERSION, shell: '1.2.3', platform: 'linux' })
    expect(d.capabilities).toEqual([
      'app@1',
      'tabs@1',
      'device@1',
      'setup@1',
      'profile@1',
      'canvas@1',
      'browser@1',
      'pty@1',
      'screen@1',
      'update@1',
      'pick@1',
    ])
    expect(d.supports('tabs@1')).toBe(true)
    expect(d.supports('tabs@2' as never)).toBe(false)
  })

  it('a refused call rejects with the error object, and a good one resolves', async () => {
    const { api: d } = api(host.iframe)
    await expect(d.tabs.list()).rejects.toEqual({ code: 'origin' })
    const ok = api().api
    await expect(ok.tabs.list()).resolves.toEqual([])
    await expect(ok.device.status()).resolves.toEqual({ paired: false, connected: false })
  })

  it('arguments are parsed before they leave', async () => {
    const { api: d } = api()
    await expect(d.tabs.show('t1', { x: 0, y: 0, width: -1, height: 1 })).rejects.toEqual({
      code: 'invalid',
    })
    await expect(d.tabs.hide('')).rejects.toEqual({ code: 'invalid' })
  })

  it('onChange hears only well-formed tab lists, and stops when unsubscribed', () => {
    const { api: d, emit } = api()
    const got: unknown[] = []
    const off = d.tabs.onChange((t) => got.push(t))
    const good = [{ id: 't1', title: 'x', url: 'https://a.test/', loading: false, shown: false }]
    emit(BRIDGE_EVENTS.tabsChanged.channel, good)
    emit(BRIDGE_EVENTS.tabsChanged.channel, [{ ...good[0], cookies: 'c' }])
    emit(BRIDGE_EVENTS.tabsChanged.channel, 'junk')
    expect(got).toEqual([good])
    off()
    emit(BRIDGE_EVENTS.tabsChanged.channel, good)
    expect(got).toHaveLength(1)
    expect(BRIDGE_CHANNELS.tabsList.capability).toBe('tabs@1')
  })

  it('onInput hears a tab id only, parsed, and stops after unsubscribe', () => {
    const { api: d, emit } = api()
    const got: unknown[][] = []
    const off = d.tabs.onInput((...a: unknown[]) => void got.push(a))
    emit(BRIDGE_EVENTS.tabsInput.channel, 't1')
    emit(BRIDGE_EVENTS.tabsInput.channel, { id: 't1', x: 3 })
    emit(BRIDGE_EVENTS.tabsInput.channel, '')
    expect(got).toEqual([['t1']])
    off()
    emit(BRIDGE_EVENTS.tabsInput.channel, 't1')
    expect(got).toHaveLength(1)
  })

  it('profile lists and clears through its channels', async () => {
    const d = api().api
    await expect(d.profile.list()).resolves.toEqual([])
    await expect(d.profile.clear()).resolves.toBeUndefined()
    await expect(d.profile.clear('github.com')).resolves.toBeUndefined()
    await expect(d.profile.clear('https://github.com')).rejects.toEqual({ code: 'invalid' })
    expect(BRIDGE_CHANNELS.profileList.capability).toBe('profile@1')
  })
})

describe('setup on the page follows what the providers brought', () => {
  const io = (h = host): PreloadIo => ({
    invoke: (c, raw) => h.invoke(c, raw, h.mainFrame),
    subscribe: () => () => undefined,
  })

  it('without texts the page sees status, pair, signIn and Claude Code’s setup only', async () => {
    const d = buildApi(io(), { shell: '1.2.3', platform: 'linux' })
    expect(Object.keys(d.setup).sort()).toEqual(['claude', 'pair', 'signIn', 'status'])
    await expect(d.setup.status()).resolves.toEqual({ paired: false })
  })

  it('with texts it sees openSettings, startDrag and the texts calls', () => {
    const d = buildApi(io(), { shell: '1.2.3', platform: 'darwin', setupAreas: ['texts'] })
    expect(Object.keys(d.setup).sort()).toEqual(
      ['claude', 'openSettings', 'pair', 'signIn', 'startDrag', 'status', 'texts'].sort(),
    )
    expect(Object.keys(d.setup.texts ?? {}).sort()).toEqual(
      ['checkAutomation', 'disable', 'enable', 'pause', 'showExclusions'].sort(),
    )
  })

  it('the preload takes only known areas from the main process’s argument', () => {
    expect(parseSetupAreas(null)).toEqual([])
    expect(parseSetupAreas('')).toEqual([])
    expect(parseSetupAreas('texts')).toEqual(['texts'])
    expect(parseSetupAreas('texts,screen,../x')).toEqual(['texts'])
  })

  it('a refused setup call rejects with the error object; a bad link never leaves', async () => {
    const d = buildApi(
      { invoke: (c, raw) => host.invoke(c, raw, host.iframe), subscribe: () => () => undefined },
      { shell: '1.2.3', platform: 'linux' },
    )
    await expect(d.setup.status()).rejects.toEqual({ code: 'origin' })
    await expect(api().api.setup.pair('')).rejects.toEqual({ code: 'invalid' })
  })
})

describe('window.groverDesktop.setup.claude, end to end through the bridge', () => {
  const file = '/Users/avery/.local/bin/claude'
  const claude = () =>
    createClaudeCode({
      store: memoryClaudeStore(),
      pick: () => Promise.resolve(null),
      base: { HOME: '/Users/avery', PATH: '/usr/bin' },
      run: (f) =>
        Promise.resolve(
          f === file ? { code: 0, stdout: '2.0.14 (Claude Code)' } : { code: 127, stdout: '' },
        ),
      runs: (f) => f === file,
    })

  it('status, check, use and choose answer through the main view’s top frame only', async () => {
    const h = fakeBridgeHost({ claude: claude() })
    const d = h.desktop()
    await expect(d.setup.claude?.status()).resolves.toEqual({ state: 'not_set_up' })
    await expect(d.setup.claude?.check()).resolves.toEqual({
      ok: true,
      status: { state: 'set', path: file, version: '2.0.14' },
    })
    await expect(d.setup.claude?.use('/Users/avery/other/claude')).resolves.toEqual({
      ok: false,
      why: 'not_found',
    })
    await expect(d.setup.claude?.choose()).resolves.toEqual({ ok: false, why: 'cancelled' })
    await expect(h.desktop(h.iframe).setup.claude?.status()).rejects.toEqual({ code: 'origin' })
    await expect(d.setup.claude?.use('')).rejects.toEqual({ code: 'invalid' })
  })

  it('a shell without the finder answers unsupported', async () => {
    await expect(fakeBridgeHost().desktop().setup.claude?.status()).rejects.toEqual({
      code: 'unsupported',
    })
  })
})

describe('window.groverDesktop.pty and .app, end to end through the bridge', () => {
  const GRANT = 'q3J9vB0xL2mN7pR4sT6uW8yZ1aC3eG5iK7oQ9dF2hJ4'
  let t: BridgeUnderTest
  const made: BridgeUnderTest[] = []
  afterEach(() => made.splice(0).forEach((m) => m.remove()))

  /** The page's api over a fake shell whose pty@1 is the real bridge over fakes. */
  function page(sender?: 'iframe') {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    made.push(t)
    const h = fakeBridgeHost({ ptys: t.bridge })
    const listeners = new Map<ChannelName, Set<(p: unknown) => void>>()
    const io: PreloadIo = {
      invoke: (c, raw) => h.invoke(c, raw, sender ? h.iframe : h.mainFrame),
      subscribe(c, fn) {
        const set = listeners.get(c) ?? new Set()
        set.add(fn)
        listeners.set(c, set)
        return () => void set.delete(fn)
      },
    }
    return {
      d: buildApi(io, { shell: '1.2.3', platform: 'darwin' }),
      emit: (c: ChannelName, p: unknown) => listeners.get(c)?.forEach((l) => l(p)),
    }
  }

  it('the page names its account, spawns by grant, attaches, writes, lists, acks and kills', async () => {
    const { d } = page()
    expect(d.supports('pty@1')).toBe(true)
    await d.app.account('acct-dana')
    const r = await d.pty.spawn(GRANT, { cols: 80, rows: 24 })
    expect(r).toEqual({ ok: true, ptyId: 'pty-1', session: 'row-7d3e' })
    t.ptys[0]?.print('hello')
    const a = await d.pty.attach('pty-1')
    expect(new TextDecoder().decode(a.tail)).toBe('hello')
    await expect(d.pty.write('pty-1', new TextEncoder().encode('x'))).resolves.toBeUndefined()
    await expect(d.pty.resize('pty-1', { cols: 90, rows: 30 })).resolves.toBeUndefined()
    await expect(d.pty.ack('pty-1', 5)).resolves.toBeUndefined()
    expect(await d.pty.list()).toEqual([
      { ptyId: 'pty-1', session: 'row-7d3e', size: { cols: 90, rows: 30 } },
    ])
    await expect(d.pty.probe('claude')).resolves.toEqual({ found: true, version: '2.0.14' })
    await expect(d.pty.kill('pty-1')).resolves.toBeUndefined()
    await expect(d.pty.kill('pty-unknown')).rejects.toEqual({ code: 'not_found' })
  })

  it('only the main view may call pty@1 or app.account; bad arguments never leave', async () => {
    const { d } = page('iframe')
    await expect(d.pty.list()).rejects.toEqual({ code: 'origin' })
    await expect(d.app.account('acct-dana')).rejects.toEqual({ code: 'origin' })
    const ok = page().d
    await expect(ok.pty.probe('/bin/sh')).rejects.toEqual({ code: 'invalid' })
    await expect(ok.pty.write('p', new Uint8Array(64 * 1024 + 1))).rejects.toEqual({
      code: 'invalid',
    })
  })

  it('the events hear only well-formed payloads', () => {
    const { d, emit } = page()
    const got: unknown[] = []
    d.pty.onData((x) => got.push(x))
    d.pty.onExit((x) => got.push(x))
    d.pty.onSignal((x) => got.push(x))
    const bytes = new Uint8Array([1])
    emit(BRIDGE_EVENTS.ptyData.channel, { ptyId: 'p1', bytes })
    emit(BRIDGE_EVENTS.ptyData.channel, { ptyId: 'p1', bytes: 'x' })
    emit(BRIDGE_EVENTS.ptyExit.channel, { ptyId: 'p1', code: 0 })
    emit(BRIDGE_EVENTS.ptyExit.channel, { ptyId: 'p1' })
    emit(BRIDGE_EVENTS.ptySignal.channel, { ptyId: 'p1', name: 'idle' })
    emit(BRIDGE_EVENTS.ptySignal.channel, { ptyId: 'p1', name: 'IDLE' })
    expect(got).toEqual([
      { ptyId: 'p1', bytes },
      { ptyId: 'p1', code: 0 },
      { ptyId: 'p1', name: 'idle' },
    ])
  })
})
