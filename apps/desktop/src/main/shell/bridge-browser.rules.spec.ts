import { BRIDGE_CHANNELS } from '../../contracts/bridge'
import type { IpcSender } from '../../contracts/ipc'
import { fakeBridgeHost, fakeCanvasTab, fakePersonTabs, fakeTabs } from '../../fakes'
import { createProfileBridge, memoryProfileJar } from '../device/view/profile-bridge'
import { createSetup } from '../setup/setup'
import { createBridge } from './bridge-handlers'

// the shell's `browser@1`
// handlers: the main view's top frame only, zod both ways, the person-tab manager decides. Made-up
// chats and pages only.

const ORIGIN = 'https://app.example.test'
const main: IpcSender = { url: `${ORIGIN}/canvas`, isMainFrame: true }
const R = { x: 10, y: 10, width: 200, height: 100 }
const CREW = 'th_crew'

function shell(withBrowser = true) {
  const browser = fakePersonTabs()
  const refused: string[] = []
  const bridge = createBridge({
    origin: ORIGIN,
    tabs: fakeTabs(),
    shellVersion: '1.2.3',
    platform: 'linux',
    device: () => ({ paired: false, connected: false }),
    setup: createSetup({
      origin: ORIGIN,
      device: () => null,
      texts: () => null,
      openExternal: () => Promise.resolve(),
      log: () => undefined,
    }),
    profile: createProfileBridge(memoryProfileJar()),
    canvas: fakeCanvasTab(ORIGIN),
    ...(withBrowser ? { browser } : {}),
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
  const call = (name: keyof typeof BRIDGE_CHANNELS, raw: unknown, sender: IpcSender = main) =>
    bridge.handlers[BRIDGE_CHANNELS[name].channel]?.(sender, raw)
  return { bridge, browser, call, refused }
}

const BROWSER_CALLS = [
  ['browserList', { threadId: CREW }],
  ['browserOpen', { threadId: CREW, url: 'docs.example.com' }],
  ['browserNavigate', { id: 'btab-0a1b2c3d-0001', url: 'docs.example.com' }],
  ['browserBack', { id: 'btab-0a1b2c3d-0001' }],
  ['browserForward', { id: 'btab-0a1b2c3d-0001' }],
  ['browserReload', { id: 'btab-0a1b2c3d-0001' }],
  ['browserStop', { id: 'btab-0a1b2c3d-0001' }],
  ['browserShow', { id: 'btab-0a1b2c3d-0001', rect: R }],
  ['browserHide', { id: 'btab-0a1b2c3d-0001' }],
  ['browserClose', { id: 'btab-0a1b2c3d-0001' }],
] as const

describe('only the main view may call browser@1', () => {
  const callers: Array<[string, IpcSender]> = [
    ['a tab view', { url: 'https://shop.example.test/cart', isMainFrame: true }],
    ['an iframe of the app', { url: `${ORIGIN}/embed`, isMainFrame: false }],
    ['a look-alike origin', { url: 'https://app.example.test.evil.test/', isMainFrame: true }],
    ['the offline page', { url: 'file:///static/offline.html', isMainFrame: true }],
  ]
  it.each(callers)(
    '%s gets origin on every browser channel and nothing is opened',
    async (_n, sender) => {
      const s = shell()
      for (const [name, raw] of BROWSER_CALLS)
        expect(await s.call(name, raw, sender)).toEqual({ code: 'origin' })
      expect(s.browser.list(CREW)).toEqual([])
      expect(s.refused).toHaveLength(BROWSER_CALLS.length)
    },
  )
})

describe('the calls', () => {
  it('open then list, navigate, show, hide, close answer as the contract says', async () => {
    const s = shell()
    const opened = (await s.call('browserOpen', { threadId: CREW, url: 'docs.example.com' })) as {
      id: string
    }
    expect(opened.id).toMatch(/^btab-/)
    expect(await s.call('browserList', { threadId: CREW })).toEqual([
      expect.objectContaining({
        id: opened.id,
        url: 'https://docs.example.com/',
        sleeping: false,
        private: false,
      }),
    ])
    expect(
      await s.call('browserNavigate', { id: opened.id, url: 'rotas.example.com/week' }),
    ).toBeNull()
    expect(await s.call('browserShow', { id: opened.id, rect: R })).toBeNull()
    expect(await s.call('browserHide', { id: opened.id })).toBeNull()
    expect(await s.call('browserClose', { id: opened.id })).toBeNull()
    expect(await s.call('browserList', { threadId: CREW })).toEqual([])
  })

  it('a bad address answers invalid; an unknown tab not_found; arguments not in the schema invalid', async () => {
    const s = shell()
    expect(await s.call('browserOpen', { threadId: CREW, url: 'javascript:alert(1)' })).toEqual({
      code: 'invalid',
    })
    expect(await s.call('browserBack', { id: 'btab-0a1b2c3d-0001' })).toEqual({ code: 'not_found' })
    expect(await s.call('browserOpen', { threadId: CREW, url: 'a.example.com', extra: 1 })).toEqual(
      { code: 'invalid' },
    )
    expect(await s.call('browserBack', { id: 'tab-0a1b2c3d-0001' })).toEqual({ code: 'invalid' }) // a TabsPort id
  })

  it('a full chat answers busy', async () => {
    const s = shell()
    for (let i = 0; i < 20; i++)
      await s.call('browserOpen', { threadId: CREW, url: `s${i}.example.com` })
    expect(await s.call('browserOpen', { threadId: CREW, url: 'one-more.example.com' })).toEqual({
      code: 'busy',
    })
  })

  it('the list carries the full URL, query and fragment (the work-tab list scrubs them)', async () => {
    const s = shell()
    await s.call('browserOpen', {
      threadId: CREW,
      url: 'https://docs.example.com/handbook?page=2#top',
    })
    expect(await s.call('browserList', { threadId: CREW })).toEqual([
      expect.objectContaining({ url: 'https://docs.example.com/handbook?page=2#top' }),
    ])
  })

  it('a shell with no person-tab manager answers browser calls unsupported', async () => {
    const s = shell(false)
    for (const [name, raw] of BROWSER_CALLS)
      expect(await s.call(name, raw)).toEqual({ code: 'unsupported' })
  })

  it("onBrowserChange gives the main view one chat's list, and the work-tab handlers never carry it", async () => {
    const s = shell()
    const heard: unknown[] = []
    const off = s.bridge.onBrowserChange((e) => heard.push(e))
    await s.call('browserOpen', { threadId: CREW, url: 'docs.example.com' })
    expect(heard).toEqual([{ threadId: CREW, tabs: [expect.objectContaining({ threadId: CREW })] }])
    expect(await s.call('tabsList', undefined)).toEqual([])
    off()
    await s.call('browserOpen', { threadId: CREW, url: 'rotas.example.com' })
    expect(heard).toHaveLength(1)
  })
})

describe("the page's window.groverDesktop.browser", () => {
  it('a refused call rejects with the BridgeError, a good one resolves, and onChange hears the main view only', async () => {
    const h = fakeBridgeHost()
    const page = h.desktop()
    const heard: unknown[] = []
    page.browser.onChange((e) => heard.push(e))
    const { id } = await page.browser.open({ threadId: CREW, url: 'docs.example.com' })
    await page.browser.navigate(id, 'rotas.example.com')
    await expect(page.browser.navigate(id, 'file:///etc/passwd')).rejects.toEqual({
      code: 'invalid',
    })
    await expect(page.browser.reload('btab-0a1b2c3d-0001')).rejects.toEqual({ code: 'not_found' })
    expect(heard.length).toBeGreaterThan(0)
    // a tab view's page and an iframe are refused, and their onChange hears nothing
    const other = h.desktop(h.tab)
    await expect(other.browser.list(CREW)).rejects.toEqual({ code: 'origin' })
    const quiet: unknown[] = []
    other.browser.onChange((e) => quiet.push(e))
    await page.browser.open({ threadId: CREW, url: 'third.example.com' })
    expect(quiet).toEqual([])
  })

  it('a shell that lacks browser@1 answers unsupported and supports() says so', async () => {
    const h = fakeBridgeHost({ capabilities: ['app@1', 'tabs@1'] })
    const page = h.desktop()
    expect(page.supports('browser@1')).toBe(false)
    await expect(page.browser.list(CREW)).rejects.toEqual({ code: 'unsupported' })
  })
})
