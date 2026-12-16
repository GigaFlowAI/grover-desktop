import { BRIDGE_CHANNELS, BRIDGE_EVENTS, BRIDGE_VERSION } from '../contracts/bridge'
import type { ChannelName } from '../contracts/ipc'
import { fakeBridgeHost } from '../fakes'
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
      'session@1',
      'browser@1',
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

  it('without texts the page sees status, pair and signIn only', async () => {
    const d = buildApi(io(), { shell: '1.2.3', platform: 'linux' })
    expect(Object.keys(d.setup).sort()).toEqual(['pair', 'signIn', 'status'])
    await expect(d.setup.status()).resolves.toEqual({ paired: false })
  })

  it('with texts it sees openSettings, startDrag and the texts calls', () => {
    const d = buildApi(io(), { shell: '1.2.3', platform: 'darwin', setupAreas: ['texts'] })
    expect(Object.keys(d.setup).sort()).toEqual(
      ['openSettings', 'pair', 'signIn', 'startDrag', 'status', 'texts'].sort(),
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
