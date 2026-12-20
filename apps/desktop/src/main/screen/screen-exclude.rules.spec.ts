import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { ScreenEnded } from '../../contracts/screen'
import { mainPermissionAllowed } from '../shell/permissions.rules'
import { windowsOn } from './screen-share'
import { BUILT_IN, DELL, MAIN, ORIGIN, screenUnderTest } from './testing'

// Grover's windows
// stay out of the frames while an arm or a track lives, and come back when it ends; `ownWindows`
// names their rectangles for the masking fallback; no other partition can capture a display.

const SRC = join(__dirname, '..', '..')
const read = (f: string): string => readFileSync(join(SRC, f), 'utf8')
const files = (dir: string): string[] =>
  readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts')
        ? [join(dir, e.name)]
        : [],
  )

const live = async () => {
  const t = screenUnderTest()
  const heard: ScreenEnded[] = []
  t.share.onEnded((why) => heard.push(why))
  await t.share.arm(String(DELL.id))
  expect(await t.share.request(MAIN)).not.toBeNull()
  return { t, heard }
}

describe('ownWindows, the masking fallback’s rectangles', () => {
  it('each Grover window’s part on the display, from its top left, in points', () => {
    const w = (x: number, y: number, width: number, height: number) => ({
      setContentProtection: () => undefined,
      getBounds: () => ({ x, y, width, height }),
      isDestroyed: () => false,
    })
    expect(
      windowsOn(DELL, [
        w(1600, 100, 500, 700), // wholly on the DELL
        w(1300, 50, 400, 300), // across both displays: the DELL's part only
        w(100, 80, 1200, 800), // on the built-in display only
      ]),
    ).toEqual([
      { x: 88, y: 100, width: 500, height: 700 },
      { x: 0, y: 50, width: 188, height: 300 },
    ])
  })

  it('through the share; an unknown display answers no rectangles; a closed window is left out', async () => {
    const t = screenUnderTest()
    const child = t.open({ x: 1600, y: 100, width: 500, height: 700 })
    expect(await t.share.ownWindows(String(DELL.id))).toEqual([
      { x: 88, y: 100, width: 500, height: 700 },
    ])
    expect(await t.share.ownWindows(String(BUILT_IN.id))).toEqual([
      { x: 100, y: 80, width: 1200, height: 800 },
    ])
    child.destroyed = true
    expect(await t.share.ownWindows(String(DELL.id))).toEqual([])
    expect(await t.share.ownWindows('424242')).toEqual([])
  })
})

describe('the track ends outside the page, and protection comes off', () => {
  it('the shared display removed: the page hears display; Grover shows again', async () => {
    const { t, heard } = await live()
    expect(t.windows[0]?.protected).toBe(true)
    t.removeDisplay(BUILT_IN.id) // another display: nothing ends
    expect(heard).toEqual([])
    t.removeDisplay(DELL.id)
    expect(heard).toEqual(['display'])
    expect(t.windows[0]?.protected).toBe(false)
    expect(t.share.protecting()).toBe(false)
  })

  it('Screen Recording turned off while live: the page hears permission', async () => {
    const { t, heard } = await live()
    t.advance(2_000)
    expect(heard).toEqual([])
    t.setPreflight('denied')
    t.advance(2_000)
    expect(heard).toEqual(['permission'])
    expect(t.windows[0]?.protected).toBe(false)
  })

  it('the page reloads or goes: protection comes off, and no one is told', async () => {
    const { t, heard } = await live()
    t.share.dropPage()
    expect(heard).toEqual([])
    expect(t.windows[0]?.protected).toBe(false)
    expect(t.share.protecting()).toBe(false)
  })

  it('the app quits: protection comes off', async () => {
    const { t } = await live()
    t.share.close()
    expect(t.windows.every((w) => !w.protected)).toBe(true)
  })

  it('a window opened after the track ended is left alone', async () => {
    const { t } = await live()
    t.share.dropPage()
    expect(t.open().protected).toBe(false)
  })
})

describe('no other partition captures a display', () => {
  it('only screen-electron sets a display-media handler, on the main view’s session', () => {
    const set = files('main').filter((f) => read(f).includes('setDisplayMediaRequestHandler('))
    expect(set.map((f) => relative('main', f))).toEqual([join('screen', 'screen-electron.ts')])
    const shell = read('main/shell/index.ts')
    expect(shell).toContain('electronScreen({ main: wc,')
    // The main view's permission guard asks the share whether an arm waits, per call.
    expect(shell).toContain(
      'guardMainSession(wc, deps.origin, () => screen?.share.armed() ?? false)',
    )
    const guard = read('main/shell/main-session.ts')
    expect(guard.match(/displayArmed: displayArmed\(\)/g)).toHaveLength(2)
    expect(guard.match(/isMainView: contents === wc/g)).toHaveLength(2)
  })

  it('every BaseWindow the app makes while live is announced, so it is hidden too', () => {
    // Electron's `browser-window-created` fires for a BrowserWindow only.
    const made = files('main')
      .filter((f) => !f.split(/[\\/]/).includes('e2e'))
      .filter((f) => /new BaseWindow\(/.test(read(f)))
      .map((f) => relative('main', f))
      .sort()
    expect(made).toEqual([join('shell', 'popups.ts'), join('shell', 'window.ts')])
    expect(read('main/shell/popups.ts')).toMatch(/announceWindow\(\s*new BaseWindow\(/)
    expect(read('main/screen/screen-electron.ts')).toContain('onWindowAnnounced(fn)')
    // The main window is made before any share, and `windows()` lists it.
  })

  it('DevTools, which protection can’t reach, is closed and stays shut while protecting', () => {
    expect(read('main/screen/screen-electron.ts')).toContain('o.main.closeDevTools()')
    expect(read('main/shell/index.ts')).toContain(
      'devTools: () => screen?.share.protecting() || wc.toggleDevTools(),',
    )
  })

  it('the tab, person-tab and canvas partitions deny every permission, display-capture included', () => {
    expect(read('main/tabs/electron.ts')).toContain(
      'ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))',
    )
    expect(read('main/canvas/canvas-electron.ts')).toContain(
      'ses.setPermissionRequestHandler((_wc, _p, callback) => callback(false))',
    )
    expect(read('main/browser/browser-session.ts')).toContain(
      'ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))',
    )
  })

  it('the capture is video only: no system audio, no system picker', () => {
    const glue = read('main/screen/screen-electron.ts')
    expect(glue).toContain('callback(source ? { video: source } : null)')
    expect(glue).not.toMatch(/audio:|loopback/)
    expect(glue).toContain('useSystemPicker: false')
  })

  it('the main view gets display-capture only while armed, from its top frame on the Grover origin', () => {
    const ask = (over: Partial<Parameters<typeof mainPermissionAllowed>[0]>) =>
      mainPermissionAllowed(
        {
          permission: 'display-capture',
          requestingUrl: `${ORIGIN}/c/th_crew`,
          isMainView: true,
          isMainFrame: true,
          displayArmed: true,
          ...over,
        },
        ORIGIN,
      )
    expect(ask({})).toBe(true)
    expect(ask({ displayArmed: false })).toBe(false)
    expect(ask({ isMainFrame: false })).toBe(false)
    expect(ask({ isMainView: false })).toBe(false)
    expect(ask({ requestingUrl: 'https://evil.test/' })).toBe(false)
    // An arm grants display-capture only, nothing else.
    expect(ask({ permission: 'geolocation' })).toBe(false)
  })
})
