import { setupResultSchema } from '@grover/device-protocol'
import {
  BRIDGE_CHANNELS,
  BRIDGE_VERSION,
  PTY_TAIL_MAX,
  PTY_UNACKED_MAX,
  PTY_WRITE_MAX,
  SCREEN_ARM_MS,
  SCREEN_DISPLAYS_MAX,
  CAPABILITIES,
  BRIDGE_EVENTS,
  bridgeInfoSchema,
  browserChangedSchema,
  browserOpenSchema,
  browserTabIdSchema,
  browserTabSchema,
  claudeCodeResultSchema,
  claudeCodeStatusSchema,
  claudeUseArgsSchema,
  deviceStatusSchema,
  ptyProbeSchema,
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
      'browser@1',
      'pty@1',
      'screen@1',
      'update@1',
      'pick@1',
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
  it('removing session@1 was a major (2.0.0); setup.claude (2.1.0), screen@1 (2.2.0), pty.chat (2.3.0), update@1 (2.4.0) and pick@1 (2.5.0) are additive', () => {
    expect(BRIDGE_VERSION).toBe('2.5.0')
    expect(CAPABILITIES).not.toContain('session@1')
    expect(Object.values(BRIDGE_CHANNELS).map((c) => c.channel)).not.toContainEqual(
      expect.stringMatching(/^grover:session\./),
    )
    expect(Object.values(BRIDGE_EVENTS).map((e) => e.channel)).not.toContainEqual(
      expect.stringMatching(/^grover:session\./),
    )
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

  it('additive: tabs@1 still has only list, show and hide; only session@1 leaving raised the major', () => {
    const tabs = Object.values(BRIDGE_CHANNELS).filter((c) => c.capability === 'tabs@1')
    expect(tabs.map((c) => c.channel).sort()).toEqual([
      'grover:tabs.hide@1',
      'grover:tabs.list@1',
      'grover:tabs.show@1',
    ])
    expect(BRIDGE_VERSION.startsWith('2.')).toBe(true)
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

describe('the pty@1 contract (bridge 1.10.0)', () => {
  const C = BRIDGE_CHANNELS
  const GRANT = 'q3J9vB0xL2mN7pR4sT6uW8yZ1aC3eG5iK7oQ9dF2hJ4'

  it('pty@1 has probe, spawn, attach, write, resize, kill, list, ack and chat; app@1 gains account', () => {
    const pty = Object.values(C).filter((c) => c.capability === 'pty@1')
    expect(pty.map((c) => c.channel).sort()).toEqual(
      ['probe', 'spawn', 'attach', 'write', 'resize', 'kill', 'list', 'ack', 'chat']
        .map((m) => `grover:pty.${m}@1`)
        .sort(),
    )
    expect(C.appAccount).toMatchObject({ channel: 'grover:app.account@1', capability: 'app@1' })
  })

  it('data, exit and signal are events to the main view, each strictly shaped', () => {
    const E = BRIDGE_EVENTS
    expect([E.ptyData.channel, E.ptyExit.channel, E.ptySignal.channel]).toEqual([
      'grover:pty.data@1',
      'grover:pty.exit@1',
      'grover:pty.signal@1',
    ])
    const bytes = new Uint8Array([104, 105])
    expect(E.ptyData.payload.safeParse({ ptyId: 'p1', bytes }).success).toBe(true)
    expect(E.ptyData.payload.safeParse({ ptyId: 'p1', bytes: 'hi' }).success).toBe(false)
    expect(E.ptyExit.payload.safeParse({ ptyId: 'p1', code: null }).success).toBe(true)
    expect(E.ptyExit.payload.safeParse({ ptyId: 'p1', code: 1.5 }).success).toBe(false)
    expect(E.ptySignal.payload.safeParse({ ptyId: 'p1', name: 'idle' }).success).toBe(true)
    expect(E.ptySignal.payload.safeParse({ ptyId: 'p1', name: '../idle' }).success).toBe(false)
    expect(E.ptySignal.payload.safeParse({ ptyId: 'p1', name: 'idle', file: '/x' }).success).toBe(
      false,
    )
  })

  it('spawn takes a launch grant and a size, never argv; its answer is the PTY or a refusal', () => {
    const args = C.ptySpawn.schema.args
    expect(args.safeParse({ grant: GRANT, size: { cols: 80, rows: 24 } }).success).toBe(true)
    expect(
      args.safeParse({ grant: GRANT, size: { cols: 80, rows: 24 }, argv: ['claude'] }).success,
    ).toBe(false)
    expect(args.safeParse({ grant: 'short', size: { cols: 80, rows: 24 } }).success).toBe(false)
    expect(args.safeParse({ grant: GRANT, size: { cols: 9, rows: 24 } }).success).toBe(false)
    expect(args.safeParse({ grant: GRANT, size: { cols: 80, rows: 201 } }).success).toBe(false)
    const answer = C.ptySpawn.schema.answer
    expect(answer.safeParse({ ok: true, ptyId: 'p1', session: 'row-1' }).success).toBe(true)
    for (const refused of ['not-allowed', 'grant', 'busy'])
      expect(answer.safeParse({ ok: false, refused }).success).toBe(true)
    expect(answer.safeParse({ ok: false, refused: 'other' }).success).toBe(false)
  })

  it('probe takes a bare binary name, never a path, and answers found and a version', () => {
    const { args, answer } = C.ptyProbe.schema
    expect(args.safeParse({ binary: 'claude' }).success).toBe(true)
    for (const binary of ['/usr/bin/claude', '../claude', 'Claude', 'claude --x', ''])
      expect(args.safeParse({ binary }).success).toBe(false)
    expect(answer.safeParse({ found: true, version: '2.0.14' }).success).toBe(true)
    expect(answer.safeParse({ found: false }).success).toBe(true)
    expect(answer.safeParse({ found: true, version: 'x'.repeat(41) }).success).toBe(false)
  })

  it('attach answers the raw tail, at most 1 MB; list answers the PTY, its session and size', () => {
    expect(PTY_TAIL_MAX).toBe(1024 * 1024)
    const attached = C.ptyAttach.schema.answer
    expect(attached.safeParse({ tail: new Uint8Array(PTY_TAIL_MAX) }).success).toBe(true)
    expect(attached.safeParse({ tail: new Uint8Array(PTY_TAIL_MAX + 1) }).success).toBe(false)
    const list = C.ptyList.schema.answer
    expect(
      list.safeParse([{ ptyId: 'p1', session: 'r1', size: { cols: 80, rows: 24 } }]).success,
    ).toBe(true)
    expect(
      list.safeParse([{ ptyId: 'p1', session: 'r1', size: { cols: 80, rows: 24 }, owner: 'x' }])
        .success,
    ).toBe(false)
  })

  it('write carries at most 64 KB; ack counts bytes, never negative', () => {
    expect(PTY_WRITE_MAX).toBe(64 * 1024)
    expect(PTY_UNACKED_MAX).toBe(1024 * 1024)
    const write = C.ptyWrite.schema.args
    expect(write.safeParse({ ptyId: 'p1', bytes: new Uint8Array(PTY_WRITE_MAX) }).success).toBe(
      true,
    )
    expect(write.safeParse({ ptyId: 'p1', bytes: new Uint8Array(PTY_WRITE_MAX + 1) }).success).toBe(
      false,
    )
    const ack = C.ptyAck.schema.args
    expect(ack.safeParse({ ptyId: 'p1', bytes: 4096 }).success).toBe(true)
    expect(ack.safeParse({ ptyId: 'p1', bytes: -1 }).success).toBe(false)
    expect(ack.safeParse({ ptyId: 'p1', bytes: 1.5 }).success).toBe(false)
  })

  it('app.account takes an account (or null) and an optional reason, nothing else', () => {
    const app = C.appAccount.schema.args
    for (const v of [
      { account: 'acct-1' },
      { account: null },
      { account: null, reason: 'unauthorized' },
      { account: null, reason: 'future_reason' },
    ])
      expect(app.safeParse(v).success).toBe(true)
    for (const v of [
      { account: '' },
      { account: 'a'.repeat(101) },
      { account: null, reason: '' },
      { account: 'acct-1', extra: 1 },
      {},
    ])
      expect(app.safeParse(v).success).toBe(false)
  })
})

describe('2.1.0 adds Claude Code to setup, and probe’s needsSetup', () => {
  it('setup.claude is four setup@1 channels; no capability is added', () => {
    const claude = Object.values(BRIDGE_CHANNELS).filter((c) => /claude/i.test(c.channel))
    expect(claude.map((c) => [c.channel, c.capability]).sort()).toEqual([
      ['grover:setup.claudeCheck@1', 'setup@1'],
      ['grover:setup.claudeChoose@1', 'setup@1'],
      ['grover:setup.claudeStatus@1', 'setup@1'],
      ['grover:setup.claudeUse@1', 'setup@1'],
    ])
    // 2.1.0 added channels to setup@1 only: eight capabilities then; screen@1 (2.2.0) is the ninth, update@1
    // (2.4.0) the tenth, pick@1 (2.5.0) the eleventh.
    expect(CAPABILITIES).toHaveLength(11)
    expect(CAPABILITIES.at(-1)).toBe('pick@1')
  })

  it('answers are a status or a reason; a path is bounded', () => {
    expect(claudeCodeStatusSchema.safeParse({ state: 'not_set_up' }).success).toBe(true)
    expect(
      claudeCodeStatusSchema.safeParse({
        state: 'set',
        path: '/Users/avery/.local/bin/claude',
        version: '2.0.14',
      }).success,
    ).toBe(true)
    expect(claudeCodeResultSchema.safeParse({ ok: false, why: 'not_claude' }).success).toBe(true)
    expect(claudeCodeResultSchema.safeParse({ ok: false, why: 'nope' }).success).toBe(false)
    expect(claudeUseArgsSchema.safeParse({ path: 'x'.repeat(1025) }).success).toBe(false)
  })

  it('a probe may say needsSetup (only true), beside found: false', () => {
    expect(ptyProbeSchema.safeParse({ found: false, needsSetup: true }).success).toBe(true)
    expect(ptyProbeSchema.safeParse({ found: false, needsSetup: false }).success).toBe(false)
  })
})

describe('the screen@1 contract (bridge 2.2.0)', () => {
  const screen = Object.values(BRIDGE_CHANNELS).filter((c) => c.capability === 'screen@1')

  it('screen@1 has status, displays, arm, ownWindows and release on grover:screen.<method>@1, and one ended event', () => {
    expect(screen.map((c) => c.channel).sort()).toEqual([
      'grover:screen.arm@1',
      'grover:screen.displays@1',
      'grover:screen.ownWindows@1',
      'grover:screen.release@1',
      'grover:screen.status@1',
    ])
    expect(BRIDGE_EVENTS.screenEnded.channel).toBe('grover:screen.ended@1')
    const others = Object.values(BRIDGE_EVENTS).filter((e) =>
      e.channel.startsWith('grover:screen.'),
    )
    expect(others.map((e) => e.channel)).toEqual(['grover:screen.ended@1'])
  })

  it('additive: every earlier capability keeps its channels; the minor bumped', () => {
    expect(CAPABILITIES.slice(0, 8)).toEqual([
      'app@1',
      'tabs@1',
      'device@1',
      'setup@1',
      'profile@1',
      'canvas@1',
      'browser@1',
      'pty@1',
    ])
    expect(BRIDGE_VERSION.split('.')[0]).toBe('2')
    expect(Number(BRIDGE_VERSION.split('.')[1])).toBeGreaterThanOrEqual(2)
  })

  it('status answers granted, denied or not-asked, nothing else', () => {
    const { answer } = BRIDGE_CHANNELS.screenStatus.schema
    for (const s of ['granted', 'denied', 'not-asked'])
      expect(answer.safeParse(s).success).toBe(true)
    for (const s of ['not-determined', 'restricted', 'unknown', ''])
      expect(answer.safeParse(s).success).toBe(false)
    expect(BRIDGE_CHANNELS.screenStatus.schema.args.safeParse(undefined).success).toBe(true)
  })

  it('displays answers id, name, primary, width and height only, at most 8, no thumbnail', () => {
    const { answer } = BRIDGE_CHANNELS.screenDisplays.schema
    const d = { id: '1', name: 'Built-in Retina Display', primary: true, width: 1512, height: 982 }
    expect(answer.safeParse([d]).success).toBe(true)
    expect(answer.safeParse([{ ...d, thumbnail: 'data:image/png;base64,AA' }]).success).toBe(false)
    expect(answer.safeParse([{ ...d, id: 'screen:1:0' }]).success).toBe(false)
    expect(SCREEN_DISPLAYS_MAX).toBe(8)
    expect(answer.safeParse(Array.from({ length: 8 }, () => d)).success).toBe(true)
    expect(answer.safeParse(Array.from({ length: 9 }, () => d)).success).toBe(false)
  })

  it('arm takes a display id only, and answers armed, unknown or denied; it lapses in 10 s', () => {
    const { args, answer } = BRIDGE_CHANNELS.screenArm.schema
    expect(args.safeParse({ id: '69733378' }).success).toBe(true)
    for (const bad of [{ id: 'screen:1:0' }, { id: '' }, { id: '1', audio: true }, {}])
      expect(args.safeParse(bad).success).toBe(false)
    for (const a of ['armed', 'unknown', 'denied']) expect(answer.safeParse(a).success).toBe(true)
    expect(answer.safeParse('ok').success).toBe(false)
    expect(SCREEN_ARM_MS).toBe(10_000)
  })

  it('ownWindows takes a display id and answers rectangles only', () => {
    const { args, answer } = BRIDGE_CHANNELS.screenOwnWindows.schema
    expect(args.safeParse({ id: '1' }).success).toBe(true)
    expect(answer.safeParse([{ x: 0, y: 25, width: 800, height: 600 }]).success).toBe(true)
    expect(answer.safeParse([{ x: 0, y: 0, width: 1, height: 1, title: 'Grover' }]).success).toBe(
      false,
    )
  })

  it('release takes nothing and answers null (ok); it joins screen@1, no new capability', () => {
    const { args, answer } = BRIDGE_CHANNELS.screenRelease.schema
    expect(BRIDGE_CHANNELS.screenRelease.capability).toBe('screen@1')
    expect(args.safeParse(undefined).success).toBe(true)
    expect(args.safeParse({ id: '1' }).success).toBe(false)
    expect(answer.safeParse(null).success).toBe(true)
    expect(answer.safeParse('released').success).toBe(false)
    expect(CAPABILITIES.filter((c) => c.startsWith('screen@'))).toEqual(['screen@1'])
    expect(BRIDGE_VERSION).toBe('2.5.0')
  })

  it('ended carries the reason only: permission, display or account', () => {
    const { payload } = BRIDGE_EVENTS.screenEnded
    for (const why of ['permission', 'display', 'account'])
      expect(payload.safeParse(why).success).toBe(true)
    for (const why of ['stop', 'reload', { why: 'account' }])
      expect(payload.safeParse(why).success).toBe(false)
  })
})
