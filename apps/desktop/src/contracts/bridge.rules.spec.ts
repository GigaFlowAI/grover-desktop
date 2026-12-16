import { setupResultSchema } from '@grover/device-protocol'
import {
  BRIDGE_CHANNELS,
  BRIDGE_VERSION,
  CAPABILITIES,
  BRIDGE_EVENTS,
  bridgeInfoSchema,
  browserChangedSchema,
  browserOpenSchema,
  browserTabIdSchema,
  browserTabSchema,
  deviceStatusSchema,
  rectIsVisible,
  rectSchema,
  siteSchema,
  tabViewSchema,
} from './bridge'

// the bridge's shapes.
const view = { id: 't1', title: 'Cart', url: 'https://shop.test/cart', loading: false, shown: true }

describe('the v1 bridge', () => {
  it('exposes app@1, tabs@1, device@1, setup@1 and profile@1, and every channel names one of them', () => {
    expect([...CAPABILITIES]).toEqual([
      'app@1',
      'tabs@1',
      'device@1',
      'setup@1',
      'profile@1',
      'canvas@1',
      'session@1',
      'browser@1',
    ])
    for (const c of Object.values(BRIDGE_CHANNELS)) expect(CAPABILITIES).toContain(c.capability)
  })

  it('reports a semver bridge version and its capabilities', () => {
    expect(BRIDGE_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
    expect(
      bridgeInfoSchema.safeParse({
        version: BRIDGE_VERSION,
        shell: '0.1.0',
        platform: 'linux',
        capabilities: [...CAPABILITIES],
      }).success,
    ).toBe(true)
    expect(
      bridgeInfoSchema.safeParse({
        version: 'v1',
        shell: '0.1.0',
        platform: 'linux',
        capabilities: [],
      }).success,
    ).toBe(false)
    expect(
      bridgeInfoSchema.safeParse({
        version: BRIDGE_VERSION,
        shell: '0.1.0',
        platform: 'linux',
        capabilities: ['tabs@2'],
      }).success,
    ).toBe(false)
  })
})

describe('1.2.0 adds profile@1 and tabs.onInput, 1.3.0 a texts reason', () => {
  it('the version is 1.9.0 (canvas@1, session@1, browser@1, then listAdapters, then the account’s reason, then the download note, each additive) and the major is still 1', () => {
    expect(BRIDGE_VERSION).toBe('1.9.0')
  })

  it('a texts enable may answer part_not_started, and the bridge carries it', () => {
    expect(setupResultSchema.parse({ ok: false, why: 'part_not_started' })).toEqual({
      ok: false,
      why: 'part_not_started',
    })
  })

  it('profile@1 has list and clear, and nothing else', () => {
    const profile = Object.values(BRIDGE_CHANNELS).filter((c) => c.capability === 'profile@1')
    expect(profile.map((c) => c.channel).sort()).toEqual([
      'grover:profile.clear@1',
      'grover:profile.list@1',
    ])
  })

  it('list answers host names only; clear takes a host name or nothing', () => {
    const { profileList: list, profileClear: clear } = BRIDGE_CHANNELS
    expect(list.schema.answer.safeParse([{ site: 'github.com' }]).success).toBe(true)
    expect(list.schema.answer.safeParse([{ site: 'github.com', cookies: 'x' }]).success).toBe(false)
    expect(list.schema.answer.safeParse([{ site: 'github.com', name: 'sid' }]).success).toBe(false)
    expect(clear.schema.args.safeParse({}).success).toBe(true)
    expect(clear.schema.args.safeParse({ site: 'mail.github.com' }).success).toBe(true)
    expect(clear.schema.args.safeParse({ site: 'localhost' }).success).toBe(true)
  })

  it.each([
    'https://github.com',
    'github.com/path',
    'github.com:443',
    '-bad.com',
    'a b.com',
    '',
    'x'.repeat(254),
  ])('%j is not a host name', (site) => {
    expect(siteSchema.safeParse(site).success).toBe(false)
    expect(BRIDGE_CHANNELS.profileClear.schema.args.safeParse({ site }).success).toBe(false)
  })
})

describe('a tab on the bridge carries only five fields', () => {
  it('id, title, url, loading and shown', () => {
    expect(tabViewSchema.safeParse(view).success).toBe(true)
  })

  it.each(['state', 'steps', 'citations', 'cookies', 'html'])(
    'a %s field is refused',
    (extra) => {
      expect(tabViewSchema.safeParse({ ...view, [extra]: 'x' }).success).toBe(false)
    },
  )
})

describe('device status carries no token', () => {
  it('paired, connected and an optional device id only', () => {
    expect(deviceStatusSchema.safeParse({ paired: true, connected: false }).success).toBe(true)
    expect(
      deviceStatusSchema.safeParse({ paired: true, connected: true, deviceId: 'd1' }).success,
    ).toBe(true)
    expect(
      deviceStatusSchema.safeParse({ paired: true, connected: true, refreshToken: 'x' }).success,
    ).toBe(false)
  })
})

describe('rects', () => {
  const vp = { width: 1000, height: 800 }
  it('a rect inside the viewport shows, one partly inside shows', () => {
    expect(rectIsVisible({ x: 10, y: 10, width: 100, height: 100 }, vp)).toBe(true)
    expect(rectIsVisible({ x: 950, y: 10, width: 100, height: 100 }, vp)).toBe(true)
  })

  it.each([
    ['no width', { x: 0, y: 0, width: 0, height: 10 }],
    ['no height', { x: 0, y: 0, width: 10, height: 0 }],
    ['right of the viewport', { x: 1000, y: 0, width: 10, height: 10 }],
    ['below the viewport', { x: 0, y: 800, width: 10, height: 10 }],
    ['left of the viewport', { x: -20, y: 0, width: 20, height: 10 }],
    ['above the viewport', { x: 0, y: -20, width: 10, height: 20 }],
  ])('a rect with %s hides', (_n, r) => {
    expect(rectIsVisible(r, vp)).toBe(false)
  })

  it('a rect is finite numbers with no negative size', () => {
    expect(rectSchema.safeParse({ x: 0, y: 0, width: 10, height: 10 }).success).toBe(true)
    expect(rectSchema.safeParse({ x: Infinity, y: 0, width: 10, height: 10 }).success).toBe(false)
    expect(rectSchema.safeParse({ x: 0, y: 0, width: -1, height: 10 }).success).toBe(false)
    expect(rectSchema.safeParse({ x: 0, y: 0, width: 10 }).success).toBe(false)
  })
})

describe('browser@1', () => {
  const tab = {
    id: 'btab-0a1b2c3d-0000-4000-8000-000000000001',
    threadId: 'th_crew',
    title: 'Crew handbook',
    url: 'https://docs.example.com/handbook?page=2#top',
    loading: false,
    canGoBack: true,
    canGoForward: false,
    private: false,
    sleeping: false,
    shown: true,
  }

  it('has the ten calls on grover:browser.<method>@1, and one pushed event', () => {
    const browser = Object.values(BRIDGE_CHANNELS).filter((c) => c.capability === 'browser@1')
    expect(browser.map((c) => c.channel).sort()).toEqual(
      ['list', 'open', 'navigate', 'back', 'forward', 'reload', 'stop', 'show', 'hide', 'close']
        .map((m) => `grover:browser.${m}@1`)
        .sort(),
    )
    expect(BRIDGE_EVENTS.browserChanged.channel).toBe('grover:browser.changed@1')
  })

  it('additive: tabs@1 still has only list, show and hide, and the major is 1', () => {
    const tabs = Object.values(BRIDGE_CHANNELS).filter((c) => c.capability === 'tabs@1')
    expect(tabs.map((c) => c.channel).sort()).toEqual([
      'grover:tabs.hide@1',
      'grover:tabs.list@1',
      'grover:tabs.show@1',
    ])
    expect(BRIDGE_VERSION.startsWith('1.')).toBe(true)
  })

  it('a tab id is btab-<hex>, never a TabsPort id; the tab is strict and keeps the full URL', () => {
    expect(browserTabIdSchema.safeParse(tab.id).success).toBe(true)
    expect(browserTabIdSchema.safeParse('tab-0a1b2c3d-0000-4000-8000-000000000001').success).toBe(
      false,
    )
    expect(browserTabIdSchema.safeParse('btab-').success).toBe(false)
    expect(browserTabSchema.parse(tab).url).toBe(tab.url)
    expect(browserTabSchema.safeParse({ ...tab, token: 'x' }).success).toBe(false)
    expect(browserTabSchema.safeParse({ ...tab, url: 'x'.repeat(2001) }).success).toBe(false)
    expect(browserChangedSchema.safeParse({ threadId: 'th_crew', tabs: [tab] }).success).toBe(true)
  })

  it('open takes a chat, an address and an optional Private flag, nothing else', () => {
    expect(
      browserOpenSchema.safeParse({ threadId: 'th_crew', url: 'docs.example.com' }).success,
    ).toBe(true)
    expect(
      browserOpenSchema.safeParse({ threadId: 'th_crew', url: 'a.example.com', private: true })
        .success,
    ).toBe(true)
    expect(
      browserOpenSchema.safeParse({ threadId: 'th_crew', url: 'a.example.com', profile: 'x' })
        .success,
    ).toBe(false)
    expect(browserOpenSchema.safeParse({ threadId: 'bad id', url: 'a.example.com' }).success).toBe(
      false,
    )
  })
})
