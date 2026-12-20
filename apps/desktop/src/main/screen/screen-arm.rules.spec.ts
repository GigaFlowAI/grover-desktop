import { SCREEN_ARM_MS, type ScreenEnded } from '../../contracts/screen'
import { fakeBridgeHost } from '../../fakes'
import { BUILT_IN, DELL, MAIN, ORIGIN, screenUnderTest } from './testing'

// an
// unarmed getDisplayMedia is refused; an arm answers one request, from the main view's top
// frame on the Grover origin, within 10 s; Grover's windows are hidden before `armed`, and so is
// every window opened while it lives; an account change ends the track.

const DANA = 'acct-dana'
const LUIS = 'acct-luis'
const id = String(BUILT_IN.id)

describe('an unarmed getDisplayMedia is refused', () => {
  it('with no arm, the request handler refuses and looks up no source', async () => {
    const t = screenUnderTest()
    expect(t.share.armed()).toBe(false)
    expect(await t.share.request(MAIN)).toBeNull()
    expect(t.lookups()).toBe(0)
    expect(t.logs).toContain('screen_request_refused_unarmed')
  })
})

describe('an arm answers one request', () => {
  it('the armed request gets that display’s source; the next one is refused', async () => {
    const t = screenUnderTest()
    expect(await t.share.arm(String(DELL.id))).toBe('armed')
    expect(t.share.armed()).toBe(true)
    expect(await t.share.request(MAIN)).toEqual({ id: `screen:${DELL.id}:0` })
    expect(t.share.armed()).toBe(false)
    expect(await t.share.request(MAIN)).toBeNull()
    expect(t.lookups()).toBe(1)
  })

  it('a second arm replaces the first: the request answers the newer display', async () => {
    const t = screenUnderTest()
    await t.share.arm(id)
    await t.share.arm(String(DELL.id))
    expect(await t.share.request(MAIN)).toEqual({ id: `screen:${DELL.id}:0` })
    t.advance(SCREEN_ARM_MS)
    expect(t.logs).not.toContain('screen_arm_lapsed')
  })

  it('a display that is not there answers unknown and arms nothing', async () => {
    const t = screenUnderTest()
    expect(await t.share.arm('424242')).toBe('unknown')
    expect(t.share.armed()).toBe(false)
    expect(t.windows[0]?.protected).toBe(false)
  })

  it('Screen Recording denied (asked before, the preflight says no) answers denied', async () => {
    const t = screenUnderTest({ preflight: 'denied', asked: true })
    expect(await t.share.arm(id)).toBe('denied')
    expect(t.share.armed()).toBe(false)
    expect(t.windows[0]?.protected).toBe(false)
  })

  it('not asked yet arms; the capture is where macOS asks, and the mark is set then', async () => {
    const t = screenUnderTest({ preflight: 'not-determined' })
    expect(await t.share.status()).toBe('not-asked')
    expect(await t.share.arm(id)).toBe('armed')
    expect(t.store.marks).toBe(0)
    expect(await t.share.request(MAIN)).toEqual({ id: `screen:${id}:0` })
    expect(t.store.marks).toBe(1)
    expect(await t.share.status()).toBe('denied')
  })
})

describe('an arm lapses after 10 s', () => {
  it('10 s after arm, the request is refused and Grover’s windows show again', async () => {
    const t = screenUnderTest()
    await t.share.arm(id)
    t.advance(SCREEN_ARM_MS - 1)
    expect(t.share.armed()).toBe(true)
    t.advance(1)
    expect(t.share.armed()).toBe(false)
    expect(t.logs).toContain('screen_arm_lapsed')
    expect(await t.share.request(MAIN)).toBeNull()
    expect(t.windows[0]?.protected).toBe(false)
    expect(t.share.protecting()).toBe(false)
  })
})

describe('only the main view’s top frame on a Grover origin', () => {
  it.each([
    ['an iframe in the main view', { isMainTopFrame: false, url: `${ORIGIN}/embed` }],
    ['a tab view or the canvas view', { isMainTopFrame: false, url: 'https://shop.example.test/' }],
    ['the main view on another origin', { isMainTopFrame: true, url: 'https://evil.test/' }],
    ['the main view on the offline page', { isMainTopFrame: true, url: 'file:///offline.html' }],
    ['a frame already gone', { isMainTopFrame: false, url: '' }],
  ])('%s is refused, and the arm still waits for the page', async (_name, ask) => {
    const t = screenUnderTest()
    await t.share.arm(id)
    expect(await t.share.request(ask)).toBeNull()
    expect(t.lookups()).toBe(0)
    expect(t.share.armed()).toBe(true)
    expect(t.logs).toContain('screen_request_refused_frame')
    expect(await t.share.request(MAIN)).toEqual({ id: `screen:${id}:0` })
  })

  it('arm from an iframe or a tab view is refused at the bridge (origin), and arms nothing', async () => {
    const t = screenUnderTest()
    const host = fakeBridgeHost({ origin: ORIGIN, screen: t.share })
    await expect(host.desktop(host.iframe).screen.arm(id)).rejects.toEqual({ code: 'origin' })
    await expect(host.desktop(host.tab).screen.arm(id)).rejects.toEqual({ code: 'origin' })
    await expect(host.desktop(host.tab).screen.displays()).rejects.toEqual({ code: 'origin' })
    expect(t.share.armed()).toBe(false)
    expect(t.windows[0]?.protected).toBe(false)
    await expect(host.desktop().screen.arm(id)).resolves.toBe('armed')
  })
})

describe('Grover’s windows are hidden before armed', () => {
  it('every Grover window is protected before the page hears armed', async () => {
    const t = screenUnderTest()
    t.open({ x: 0, y: 0, width: 400, height: 300 })
    const host = fakeBridgeHost({ origin: ORIGIN, screen: t.share })
    await host
      .desktop()
      .screen.arm(id)
      .then((a) => t.events.push(a))
    expect(t.events).toEqual(['protect', 'protect', 'armed'])
    expect(t.windows.every((w) => w.protected)).toBe(true)
  })

  it('a window opened while a track is live is protected at once (an OAuth child, DevTools)', async () => {
    const t = screenUnderTest()
    await t.share.arm(id)
    await t.share.request(MAIN)
    const child = t.open()
    expect(child.protected).toBe(true)
  })

  it('a window opened while the arm waits is protected too', async () => {
    const t = screenUnderTest()
    await t.share.arm(id)
    expect(t.open().protected).toBe(true)
  })

  it('with nothing armed or live, a new window is left alone', () => {
    const t = screenUnderTest()
    expect(t.open().protected).toBe(false)
  })
})

describe('an account change ends every live track', () => {
  const live = async () => {
    const t = screenUnderTest()
    const host = fakeBridgeHost({ origin: ORIGIN, screen: t.share })
    const page = host.desktop()
    const heard: ScreenEnded[] = []
    page.screen.onEnded((why) => heard.push(why))
    await page.app.account(DANA)
    await page.screen.arm(id)
    await t.share.request(MAIN)
    return { t, page, heard }
  }

  it('another account ends the track: the page hears account, and protection comes off', async () => {
    const { t, page, heard } = await live()
    await page.app.account(LUIS)
    expect(heard).toEqual(['account'])
    expect(t.windows[0]?.protected).toBe(false)
    expect(t.share.protecting()).toBe(false)
  })

  it('a sign-out ends the track', async () => {
    const { page, heard } = await live()
    await page.app.account(null)
    expect(heard).toEqual(['account'])
  })

  it('a refused call sending the page to sign in (unauthorized) ends nothing', async () => {
    const { t, page, heard } = await live()
    await page.app.account(null, 'unauthorized')
    expect(heard).toEqual([])
    expect(t.windows[0]?.protected).toBe(true)
  })

  it('the same account again ends nothing', async () => {
    const { page, heard } = await live()
    await page.app.account(DANA)
    expect(heard).toEqual([])
  })

  it('an account change also drops a waiting arm', async () => {
    const t = screenUnderTest()
    await t.share.account(DANA)
    await t.share.arm(id)
    await t.share.account(LUIS)
    expect(t.share.armed()).toBe(false)
    expect(await t.share.request(MAIN)).toBeNull()
  })

  it('an account change while the capture source is looked up drops that capture', async () => {
    const t = screenUnderTest()
    await t.share.account(DANA)
    await t.share.arm(id)
    const pending = t.share.request(MAIN)
    await t.share.account(LUIS)
    expect(await pending).toBeNull()
    expect(t.share.protecting()).toBe(false)
  })
})

describe('release() is the page saying it stopped its track', () => {
  const live = async () => {
    const t = screenUnderTest()
    const host = fakeBridgeHost({ origin: ORIGIN, screen: t.share })
    const page = host.desktop()
    const heard: ScreenEnded[] = []
    page.screen.onEnded((why) => heard.push(why))
    await page.screen.arm(id)
    expect(await t.share.request(MAIN)).toEqual({ id: `screen:${id}:0` })
    return { t, host, page, heard }
  }

  it('release lifts protection from every window and stops the permission poll', async () => {
    const { t, page, heard } = await live()
    const child = t.open()
    expect(child.protected).toBe(true)
    await expect(page.screen.release()).resolves.toBeUndefined()
    expect(t.windows.every((w) => !w.protected)).toBe(true)
    expect(t.share.protecting()).toBe(false)
    expect(t.logs).toContain('screen_released')
    expect(heard).toEqual([])
    // A window opened after release is left alone.
    expect(t.open().protected).toBe(false)
  })

  it('a revoke in System Settings after release fires nothing', async () => {
    const { t, page, heard } = await live()
    await page.screen.release()
    t.setPreflight('denied')
    t.advance(10_000)
    expect(heard).toEqual([])
    expect(t.logs).not.toContain('screen_ended_permission')
  })

  it('a display removed after release fires no stale ended', async () => {
    const { t, page, heard } = await live()
    await page.screen.release()
    t.removeDisplay(BUILT_IN.id)
    expect(heard).toEqual([])
    expect(t.logs).not.toContain('screen_ended_display')
  })

  it('release lapses a waiting arm (Cancel after arm): the next request is refused', async () => {
    const t = screenUnderTest()
    await t.share.arm(id)
    expect(t.share.protecting()).toBe(true)
    await t.share.release()
    expect(t.share.armed()).toBe(false)
    expect(t.share.protecting()).toBe(false)
    expect(t.windows[0]?.protected).toBe(false)
    expect(await t.share.request(MAIN)).toBeNull()
    expect(t.lookups()).toBe(0)
    t.advance(SCREEN_ARM_MS)
    expect(t.logs).not.toContain('screen_arm_lapsed')
  })

  it('release while the capture source is looked up drops the source; nothing goes live', async () => {
    const t = screenUnderTest()
    const heard: ScreenEnded[] = []
    t.share.onEnded((why) => heard.push(why))
    await t.share.arm(id)
    const capture = t.share.request(MAIN)
    await t.share.release()
    expect(await capture).toBeNull()
    expect(t.logs).toContain('screen_request_ended')
    expect(t.share.protecting()).toBe(false)
    expect(t.windows[0]?.protected).toBe(false)
    // Nothing is live: a later revoke or display removal tells no one.
    t.setPreflight('denied')
    t.advance(10_000)
    t.removeDisplay(BUILT_IN.id)
    expect(heard).toEqual([])
  })

  it('release twice, or with nothing armed or live, is quiet', async () => {
    const t = screenUnderTest()
    await t.share.release()
    expect(t.logs).toEqual([])
    expect(t.events).toEqual([])
    await t.share.arm(id)
    await t.share.request(MAIN)
    await t.share.release()
    await t.share.release()
    expect(t.logs.filter((l) => l === 'screen_released')).toHaveLength(1)
    expect(t.events.filter((e) => e === 'unprotect')).toHaveLength(1)
  })

  it('after release, a new arm and capture work as the first did', async () => {
    const { t, page } = await live()
    await page.screen.release()
    expect(await page.screen.arm(String(DELL.id))).toBe('armed')
    expect(t.windows[0]?.protected).toBe(true)
    expect(await t.share.request(MAIN)).toEqual({ id: `screen:${DELL.id}:0` })
  })

  it('release from an iframe or a tab view is refused at the bridge and releases nothing', async () => {
    const { t, host } = await live()
    await expect(host.desktop(host.iframe).screen.release()).rejects.toEqual({ code: 'origin' })
    await expect(host.desktop(host.tab).screen.release()).rejects.toEqual({ code: 'origin' })
    expect(t.windows[0]?.protected).toBe(true)
    expect(t.logs).not.toContain('screen_released')
  })

  it('a shell with no screen@1 answers unsupported', async () => {
    const host = fakeBridgeHost({ origin: ORIGIN })
    await expect(host.desktop().screen.release()).rejects.toEqual({ code: 'unsupported' })
  })
})

describe('protection holds while a capture source is looked up', () => {
  it('another display removed during the lookup leaves Grover’s windows hidden', async () => {
    const t = screenUnderTest()
    await t.share.arm(id)
    const capture = t.share.request(MAIN)
    t.removeDisplay(DELL.id)
    expect(t.windows[0]?.protected).toBe(true)
    expect(await capture).toEqual({ id: `screen:${id}:0` })
    expect(t.windows[0]?.protected).toBe(true)
    expect(t.share.protecting()).toBe(true)
  })

  it('the armed display removed during the lookup: nothing goes live, protection comes off', async () => {
    const t = screenUnderTest()
    await t.share.arm(id)
    const capture = t.share.request(MAIN)
    t.removeDisplay(BUILT_IN.id)
    expect(await capture).toBeNull()
    expect(t.logs).toContain('screen_request_no_source')
    expect(t.share.protecting()).toBe(false)
  })
})

describe('windows protection can’t reach', () => {
  it('a detached DevTools closes as protection starts, before armed', async () => {
    const t = screenUnderTest()
    expect(await t.share.arm(id)).toBe('armed')
    expect(t.closedUnhidable()).toBe(1)
  })

  it('a capture lookup that failed marks nothing: status stays not-asked', async () => {
    const t = screenUnderTest({ preflight: 'not-determined' })
    t.failLookups(true)
    await t.share.arm(id)
    expect(await t.share.request(MAIN)).toBeNull()
    expect(t.store.marks).toBe(0)
    expect(await t.share.status()).toBe('not-asked')
    expect(t.share.protecting()).toBe(false)
  })
})
