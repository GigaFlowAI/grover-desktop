import type { Platform } from '@grover/device-protocol'
import {
  BRIDGE_CHANNELS,
  BRIDGE_VERSION,
  CAPABILITIES,
  SETUP_PROVIDER_CHANNELS,
  type DeviceStatus,
  type TabView,
} from '../../contracts/bridge'
import type { IpcSender } from '../../contracts/ipc'
import {
  fakeBridgeHost,
  fakeCanvasTab,
  fakeMessagesPart,
  fakeTabs,
  fakeTextsSetup,
  providersWithFakeTexts,
} from '../../fakes'
import type { TabsPort } from '../../contracts/tabs'
import { PANE_URLS } from '../capabilities/macos/panes'
import { startCapabilities } from '../capabilities/registry'
import { createProfileBridge, memoryProfileJar } from '../device/view/profile-bridge'
import { createSetup, type SetupPort } from '../setup/setup'
import { createBridge, scrubDevice, scrubTab } from './bridge-handlers'
import { setUpdateRequired } from './update.rules'

// the shell's handlers against the in-memory tabs port.
const ORIGIN = 'https://app.example.test'
const main: IpcSender = { url: `${ORIGIN}/canvas`, isMainFrame: true }
const R = { x: 10, y: 10, width: 200, height: 100 }

const noSetup = (): SetupPort =>
  createSetup({
    origin: ORIGIN,
    device: () => null,
    texts: () => null,
    openExternal: () => Promise.resolve(),
    log: () => undefined,
  })

async function setup(
  device: () => DeviceStatus = () => ({ paired: false, connected: false }),
  setupPort: SetupPort = noSetup(),
) {
  const tabs = fakeTabs()
  const opened = await tabs.open({ title: 'Shop', url: 'https://shop.test/cart?secret=1#frag' })
  if (!opened.ok) throw new Error('open')
  const refused: string[] = []
  const bridge = createBridge({
    origin: ORIGIN,
    tabs,
    shellVersion: '1.2.3',
    platform: 'linux',
    device,
    setup: setupPort,
    profile: createProfileBridge(memoryProfileJar()),
    canvas: fakeCanvasTab(ORIGIN),
    log: (_e, c) => void refused.push(c),
    placement: {
      viewport: () => ({ width: 1280, height: 800 }),
      zoom: () => 1,
      offset: () => ({ x: 0, y: 0 }),
      nextFrame: (fn) => {
        const t = setTimeout(fn, 0)
        return () => clearTimeout(t)
      },
    },
  })
  const call = (channel: keyof typeof BRIDGE_CHANNELS, raw: unknown, sender = main) =>
    bridge.handlers[BRIDGE_CHANNELS[channel].channel]?.(sender, raw)
  return { tabs, bridge, id: opened.id, call, refused }
}

describe('the bridge allows only the main view top frame', () => {
  const callers: Array<[string, IpcSender]> = [
    ['a tab view', { url: 'https://shop.test/cart', isMainFrame: true }],
    ['an iframe of the app', { url: `${ORIGIN}/embed`, isMainFrame: false }],
    ['the app on another port', { url: 'http://app.example.test/', isMainFrame: true }],
    ['a look-alike origin', { url: 'https://app.example.test.evil.test/', isMainFrame: true }],
    ['the offline page', { url: 'file:///static/offline.html', isMainFrame: true }],
    ['no url', { url: '', isMainFrame: true }],
  ]
  it.each(callers)(
    '%s is refused on every channel and changes nothing',
    async (_n, sender) => {
      const s = await setup()
      const show = jest.spyOn(s.tabs, 'show')
      const hide = jest.spyOn(s.tabs, 'hide')
      for (const name of Object.keys(BRIDGE_CHANNELS) as Array<keyof typeof BRIDGE_CHANNELS>) {
        const raw =
          name === 'tabsShow'
            ? { id: s.id, rect: R }
            : name === 'tabsHide'
              ? { id: s.id }
              : undefined
        expect(await s.call(name, raw, sender)).toEqual({ code: 'origin' })
      }
      expect(s.refused).toHaveLength(Object.keys(BRIDGE_CHANNELS).length)
      expect(show).not.toHaveBeenCalled()
      expect(hide).not.toHaveBeenCalled()
    },
  )

  it('the main view top frame is answered, and matches the fake host', async () => {
    const s = await setup()
    expect(await s.call('tabsList', undefined)).toHaveLength(1)
    const fake = fakeBridgeHost({ origin: ORIGIN })
    expect(await fake.invoke(BRIDGE_CHANNELS.tabsList.channel, undefined, fake.iframe)).toEqual({
      code: 'origin',
    })
  })

  it('bad arguments are invalid, not a throw', async () => {
    const s = await setup()
    expect(await s.call('tabsShow', { id: s.id })).toEqual({ code: 'invalid' })
    expect(await s.call('tabsHide', { id: s.id, extra: 1 })).toEqual({ code: 'invalid' })
  })
})

describe('app@1, tabs@1 and device@1', () => {
  it('every v1 channel has a handler under its capability', async () => {
    const s = await setup()
    expect(Object.keys(s.bridge.handlers).sort()).toEqual(
      Object.values(BRIDGE_CHANNELS)
        .map((c) => c.channel)
        .sort(),
    )
    expect(CAPABILITIES).toEqual([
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
  })

  it('app.info reports bridge.version, the shell, the platform and capabilities', async () => {
    const s = await setup()
    expect(await s.call('appInfo', undefined)).toEqual({
      version: BRIDGE_VERSION,
      shell: '1.2.3',
      platform: 'linux',
      capabilities: [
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
      ],
    })
  })

  it('below the minimum version tab calls answer unsupported; app and device still answer', async () => {
    const s = await setup()
    setUpdateRequired(true)
    try {
      expect(await s.call('tabsList', undefined)).toEqual({ code: 'unsupported' })
      expect(await s.call('tabsHide', { id: s.id })).toEqual({ code: 'unsupported' })
      expect(await s.call('appInfo', undefined)).toMatchObject({ version: BRIDGE_VERSION })
    } finally {
      setUpdateRequired(false)
    }
  })
})

describe('list and onChange carry only five fields', () => {
  it('the url loses its query and fragment', async () => {
    const s = await setup()
    expect(await s.call('tabsList', undefined)).toEqual([
      { id: s.id, title: 'shop.test', url: 'https://shop.test/cart', loading: false, shown: false },
    ])
  })

  it('a port that leaks more is scrubbed', () => {
    const leaky = {
      id: 't1',
      title: 'x',
      url: 'https://a.test/p?token=abc#h',
      loading: true,
      shown: true,
      cookies: 'c',
      steps: [1],
    } as TabView
    expect(scrubTab(leaky)).toEqual({
      id: 't1',
      title: 'x',
      url: 'https://a.test/p',
      loading: true,
      shown: true,
    })
    expect(scrubTab({ ...leaky, url: 'not a url' }).url).toBe('')
    expect(scrubTab({ ...leaky, url: 'about:blank' }).url).toBe('')
  })

  it('show and hide answer null, not_found for an unknown tab', async () => {
    const s = await setup()
    const shown = s.call('tabsShow', { id: s.id, rect: R })
    expect(await shown).toBeNull()
    expect(s.tabs.shown()?.id).toBe(s.id)
    expect(await s.call('tabsHide', { id: s.id })).toBeNull()
    expect(await s.call('tabsHide', { id: 'nope' })).toEqual({ code: 'not_found' })
    const port: TabsPort = s.tabs
    expect(await port.list()).toHaveLength(1)
  })
})

describe('device.status', () => {
  it('says paired and connected; nothing else leaves, never a token', async () => {
    const withToken = {
      paired: true,
      connected: true,
      deviceId: 'dev_1',
      token: 'secret',
      refreshToken: 'r',
    } as DeviceStatus
    const s = await setup(() => withToken)
    const out = await s.call('deviceStatus', undefined)
    expect(out).toEqual({ paired: true, connected: true, deviceId: 'dev_1' })
    expect(JSON.stringify(out)).not.toMatch(/secret|token/i)
    expect(scrubDevice({ paired: false, connected: false })).toEqual({
      paired: false,
      connected: false,
    })
  })

  it('the shell with no device reports unpaired', async () => {
    const s = await setup()
    expect(await s.call('deviceStatus', undefined)).toEqual({ paired: false, connected: false })
  })
})

// ---- setup@1 ----

const V = 'v'.repeat(43)
const LINK = `grover://pair?code=ABCDEFGH&host=app.example.test&verifier=${V}`

async function withSetup(platform: Platform) {
  const part = fakeMessagesPart()
  const opened: string[] = []
  const pairs: string[] = []
  // The real registry; the macOS line brings the texts calls over the in-memory part.
  const texts = fakeTextsSetup(part, {
    openSettings: (pane) => (opened.push(PANE_URLS[pane]), Promise.resolve()),
  })
  const loaded = await startCapabilities(
    {
      platform,
      appVersion: '0.1.0',
      log: () => undefined,
      host: () => null,
      drag: () => Promise.resolve(true),
      openSystemSettings: () => Promise.resolve(),
    },
    { osVersion: '15.2', providers: providersWithFakeTexts(texts) },
  )
  let paired = false
  const port = createSetup({
    origin: ORIGIN,
    device: () => ({
      status: () => ({ paired, connected: paired }),
      name: 'Grover desktop (macos)',
      pair: (link) => {
        pairs.push(link)
        paired = true
        return Promise.resolve({ ok: true, deviceId: 'dev_1' })
      },
    }),
    texts: () => loaded.texts,
    openExternal: (u) => (opened.push(u), Promise.resolve()),
    log: () => undefined,
  })
  const s = await setup(undefined, port)
  return { ...s, part, opened, pairs }
}

type ChannelKey = keyof typeof BRIDGE_CHANNELS
const SETUP_KEYS = (Object.keys(BRIDGE_CHANNELS) as ChannelKey[]).filter(
  (k) => BRIDGE_CHANNELS[k].capability === 'setup@1',
)
const setupArgs: Partial<Record<ChannelKey, unknown>> = {
  setupPair: { link: LINK },
  setupOpenSettings: { pane: 'full_disk_access' },
  setupStartDrag: { item: 'messages' },
  setupTextsPause: { on: true },
}
const PROVIDER_KEYS = SETUP_KEYS.filter((k) =>
  SETUP_PROVIDER_CHANNELS.includes(BRIDGE_CHANNELS[k].channel),
)

describe('setup@1', () => {
  it('status, pair, signIn, openSettings, startDrag, the texts calls and Claude Code’s, each under setup@1', () => {
    expect(SETUP_KEYS.map((k) => BRIDGE_CHANNELS[k].channel).sort()).toEqual(
      [
        'grover:setup.claudeCheck@1',
        'grover:setup.claudeChoose@1',
        'grover:setup.claudeStatus@1',
        'grover:setup.claudeUse@1',
        'grover:setup.status@1',
        'grover:setup.pair@1',
        'grover:setup.signIn@1',
        'grover:setup.openSettings@1',
        'grover:setup.startDrag@1',
        'grover:setup.textsEnable@1',
        'grover:setup.textsDisable@1',
        'grover:setup.textsPause@1',
        'grover:setup.textsShowExclusions@1',
        'grover:setup.textsCheckAutomation@1',
      ].sort(),
    )
    // Claude Code's calls come from the pty module, never a capability provider.
    expect(PROVIDER_KEYS.sort()).toEqual(
      SETUP_KEYS.filter(
        (k) => !['setupStatus', 'setupPair', 'setupSignIn'].includes(k) && !/Claude/.test(k),
      ).sort(),
    )
  })

  it('on a Mac the page turns texts on, pauses, opens a pane and asks for Automation', async () => {
    const s = await withSetup('macos')
    expect(await s.call('setupStatus', undefined)).toEqual({
      paired: false,
      texts: {
        state: 'off',
        paused: false,
        permissions: { full_disk_access: 'missing', automation_messages: 'unknown' },
        background: 'allowed',
        extraGrant: false,
      },
    })
    expect(await s.call('setupTextsEnable', undefined)).toEqual({ ok: true })
    expect(await s.call('setupTextsPause', { on: true })).toBeNull()
    expect(await s.call('setupTextsCheckAutomation', undefined)).toBeNull()
    expect(await s.call('setupOpenSettings', { pane: 'full_disk_access' })).toBeNull()
    expect(s.part.calls).toEqual(['enable', 'pause', 'check_automation'])
    expect(s.opened).toEqual([
      'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
    ])
    // A dev build has no nested part to drag.
    expect(await s.call('setupStartDrag', { item: 'messages' })).toEqual({
      ok: false,
      why: 'unavailable',
    })
  })

  it('a pane or drag item outside the fixed lists is invalid, and nothing opens', async () => {
    const s = await withSetup('macos')
    expect(await s.call('setupOpenSettings', { pane: 'https://evil.test' })).toEqual({
      code: 'invalid',
    })
    expect(await s.call('setupStartDrag', { item: '/etc/passwd' })).toEqual({ code: 'invalid' })
    expect(s.opened).toEqual([])
  })

  it('signIn opens the Grover platform in the person’s own browser, nowhere else', async () => {
    const s = await withSetup('linux')
    expect(await s.call('setupSignIn', undefined)).toBeNull()
    expect(s.opened).toEqual([
      expect.stringMatching(/^https:\/\/app\.example\.test\/desktop\/connect\?state=[\w-]{32}$/),
    ])
  })
})

describe('setup status carries no content', () => {
  it('whatever the part reports, only states and permissions leave', async () => {
    const s = await withSetup('macos')
    s.part.set({ enabled: true, running: true, ...({ lastMessage: 'hi', chat: 'Mom' } as object) })
    const out = await s.call('setupStatus', undefined)
    expect(JSON.stringify(out)).not.toMatch(/"hi"|Mom|lastMessage|chat/)
    expect(out).toMatchObject({ texts: { state: 'on' } })
  })
})

describe('setup@1 answers the main view top frame only, and pairs only with the build host', () => {
  const callers: Array<[string, IpcSender]> = [
    ['a tab view', { url: 'https://shop.test/cart', isMainFrame: true }],
    ['an iframe of the app', { url: `${ORIGIN}/embed`, isMainFrame: false }],
    ['a look-alike origin', { url: 'https://app.example.test.evil.test/', isMainFrame: true }],
  ]
  it.each(callers)(
    '%s is refused on every setup channel and nothing runs',
    async (_n, who) => {
      const s = await withSetup('macos')
      for (const k of SETUP_KEYS)
        expect(await s.call(k, setupArgs[k], who)).toEqual({ code: 'origin' })
      expect(s.part.calls).toEqual([])
      expect(s.opened).toEqual([])
      expect(s.pairs).toEqual([])
    },
  )

  it('a link for another host is refused before the device sees it; the build host pairs', async () => {
    const s = await withSetup('macos')
    const evil = LINK.replace('app.example.test', 'evil.test')
    expect(await s.call('setupPair', { link: evil })).toEqual({ ok: false, why: 'wrong_host' })
    expect(s.pairs).toEqual([])
    expect(await s.call('setupPair', { link: LINK })).toEqual({ ok: true })
    expect(s.pairs).toEqual([LINK])
    expect(await s.call('setupStatus', undefined)).toMatchObject({
      paired: true,
      deviceName: 'Grover desktop (macos)',
    })
  })
})

describe('setup@1 texts come from the macOS provider only', () => {
  it.each(['windows', 'linux'] as const)(
    'on %s status has no texts and every provider call is unsupported',
    async (platform) => {
      const s = await withSetup(platform)
      expect(await s.call('setupStatus', undefined)).toEqual({ paired: false })
      for (const k of PROVIDER_KEYS)
        expect(await s.call(k, setupArgs[k])).toEqual({ code: 'unsupported' })
      expect(s.part.calls).toEqual([])
      // pair and signIn work on every computer.
      expect(await s.call('setupPair', { link: LINK })).toEqual({ ok: true })
    },
  )

  it('the fake host answers setup@1 as the shell does', async () => {
    const fake = fakeBridgeHost({ origin: ORIGIN })
    expect(await fake.invoke(BRIDGE_CHANNELS.setupStatus.channel, undefined)).toEqual({
      paired: false,
    })
    expect(await fake.invoke(BRIDGE_CHANNELS.setupTextsEnable.channel, undefined)).toEqual({
      code: 'unsupported',
    })
    expect(fake.desktop().setup.texts).toBeUndefined()
  })
})
