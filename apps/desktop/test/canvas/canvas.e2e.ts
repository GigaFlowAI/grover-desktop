import { expect, test } from '@playwright/test'
import type { Fixtures } from '../fixtures/server'
import {
  bundleShell,
  screenshot,
  startFixtures,
  startShell,
  waitFor,
  type Running,
} from '../shell/helpers'

// the real canvas tab in the real shell, under xvfb.
// The fixture origin serves a made-up canvas with the API's CSP and a stand-in of its shim
// the main view opens it through `canvas@1` and listens with `onSend`. the page's
// send travels as the v1 message over the canvas preload's transport. Every abuse path a page could
// try is tried here.
let mainJs = ''
let fixtures: Fixtures
let running: Running | null = null
const T = 'th_e2e'

test.beforeAll(async () => {
  mainJs = await bundleShell()
  fixtures = await startFixtures()
})
test.afterAll(async () => {
  await fixtures.close()
})
test.afterEach(async () => {
  await running?.close()
  running = null
})

const url = (n: number): string => `${fixtures.grover}/api/v1/canvas/${T}/v/${n}?k=key${n}`

/** The shell, with the main view listening for canvas sends into `window.__sent`. */
async function launch(): Promise<Running> {
  running = await startShell(mainJs, { GROVER_DESKTOP_OAUTH_ORIGINS: fixtures.oauth }, fixtures)
  const r = running
  await waitFor(
    () => r.mainUrl(),
    (u) => u.startsWith(fixtures.grover),
  )
  await r.inMain(
    `(window.__sent = [], groverDesktop.canvas.onSend((s) => window.__sent.push(s)), true)`,
  )
  return r
}

/** Runs `code` in the canvas page; `gesture` makes it count as the person's click. */
async function inCanvas<T>(r: Running, code: string, gesture = false): Promise<T> {
  return (await r.app.evaluate(
    async ({ webContents }, a) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/api/v1/canvas/'))
      if (!wc) throw new Error('no canvas view')
      return wc.executeJavaScript(`(async () => (${a.code}))()`, a.gesture) as Promise<unknown>
    },
    { code, gesture },
  )) as T
}

/** A real mouse click on `selector` in the canvas page (the person's own input). */
async function realClick(r: Running, selector = 'h1'): Promise<void> {
  const at = await inCanvas<{ x: number; y: number }>(
    r,
    `(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } })()`,
  )
  await r.app.evaluate(({ webContents }, p) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/api/v1/canvas/'))
    for (const type of ['mouseDown', 'mouseUp'] as const)
      wc?.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1 })
  }, at)
}

const canvasUrl = (r: Running): Promise<string> =>
  r.app.evaluate(
    ({ webContents }) =>
      webContents
        .getAllWebContents()
        .find((w) => w.getURL().includes('/api/v1/canvas/'))
        ?.getURL() ?? '',
  )

async function openCanvas(r: Running, n = 1): Promise<void> {
  await r.inMain(
    `groverDesktop.canvas.open({ threadId: ${JSON.stringify(T)}, url: ${JSON.stringify(url(n))} }).then(() => groverDesktop.canvas.show({ x: 420, y: 0, width: 680, height: 760 })).then(() => true)`,
  )
  await waitFor(
    () => canvasUrl(running!),
    (u) => u === url(n),
  )
  await waitFor(
    () => inCanvas<string>(running!, `document.readyState`),
    (s) => s === 'complete',
  )
}

test('the canvas tab shows the keyed page with only the shim’s groverCanvas.send over groverCanvasHost.post', async () => {
  const r = await launch()
  await openCanvas(r)
  const seen = await inCanvas<Record<string, unknown>>(
    r,
    `({ desktop: typeof window.groverDesktop, canvas: Object.keys(window.groverCanvas), host: Object.keys(window.groverCanvasHost), node: typeof require, proc: typeof process, origin: window.origin, cookie: (() => { try { return document.cookie } catch (e) { return 'blocked' } })() })`,
  )
  expect(seen).toEqual({
    desktop: 'undefined',
    canvas: ['send'],
    host: ['post'],
    node: 'undefined',
    proc: 'undefined',
    origin: 'null', // CSP sandbox: an opaque origin, nothing shared with the app's
    cookie: 'blocked',
  })
  const partition = await r.app.evaluate(({ webContents, session }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/api/v1/canvas/'))
    return {
      app: wc?.session === session.fromPartition('persist:grover-app'),
      me: wc?.session === session.fromPartition('persist:grover-tabs-me'),
      persistent: wc?.session.isPersistent(),
    }
  })
  expect(partition).toEqual({ app: false, me: false, persistent: false })
  screenshot('canvas-01-tab')
})

test('a real click sends its words to the main view, as { threadId, words }, and the page gets ok', async () => {
  const r = await launch()
  await openCanvas(r)
  await realClick(r, '#pick')
  await waitFor(
    () => r.inMain<unknown[]>(`window.__sent`),
    (s) => s.length === 1,
  )
  expect(await r.inMain(`window.__sent`)).toEqual([{ threadId: T, words: 'picked Fri AM' }])
  expect(await inCanvas(r, `window.__ok`)).toBe(true)
})

test('a send from a timer or on load, with no click, is refused', async () => {
  const r = await launch()
  await openCanvas(r)
  const out = await inCanvas<boolean>(
    r,
    `new Promise((ok) => setTimeout(() => groverCanvas.send('picked Fri AM').then(ok), 50))`,
  )
  expect(out).toBe(false)
  expect(await inCanvas<boolean>(r, `groverCanvas.send('picked Fri AM')`)).toBe(false)
  expect(await r.inMain(`window.__sent`)).toEqual([])
})

test('overlong words are refused and a fast second click is dropped', async () => {
  const r = await launch()
  await openCanvas(r)
  await realClick(r)
  expect(await inCanvas<boolean>(r, `groverCanvas.send('x'.repeat(281))`, true)).toBe(false)
  expect(await inCanvas<boolean>(r, `groverCanvas.send('first')`, true)).toBe(true)
  expect(await inCanvas<boolean>(r, `groverCanvas.send('second')`, true)).toBe(false)
  expect(await r.inMain(`window.__sent`)).toEqual([{ threadId: T, words: 'first' }])
})

test('setting location, a meta refresh, a link, a form or a window leaves the canvas where it is', async () => {
  const r = await launch()
  await openCanvas(r)
  await realClick(r)
  await inCanvas(r, `(location.href = ${JSON.stringify(`${fixtures.shop}/cart`)}, true)`, true)
  await inCanvas(r, `(location.replace(${JSON.stringify(`${fixtures.shop}/cart`)}), true)`, true)
  await inCanvas(
    r,
    `(() => { const m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = ${JSON.stringify(`0;url=${fixtures.shop}/cart`)}; document.head.append(m); return true })()`,
  )
  await inCanvas(
    r,
    `(() => { const a = document.createElement('a'); a.href = ${JSON.stringify(`${fixtures.shop}/cart`)}; document.body.append(a); a.click(); return true })()`,
    true,
  )
  await inCanvas(
    r,
    `(() => { const f = document.createElement('form'); f.method = 'POST'; f.action = ${JSON.stringify(`${fixtures.shop}/form`)}; document.body.append(f); f.submit(); return true })()`,
    true,
  )
  const opened = await inCanvas<string>(
    r,
    `(() => { const w = window.open(${JSON.stringify(`${fixtures.shop}/cart`)}); return w === null ? 'null' : 'window' })()`,
    true,
  )
  await new Promise((ok) => setTimeout(ok, 500))
  expect(opened).toBe('null')
  expect(await canvasUrl(r)).toBe(url(1))
  expect(fixtures.state.forms).toEqual([])
  const windows = await r.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length)
  expect(windows).toBe(1)
})

test('a fetch or an outside image never reaches the network', async () => {
  const r = await launch()
  await openCanvas(r)
  const out = await inCanvas<{ fetch: string; img: string }>(
    r,
    `(async () => {
      const fetchOut = await fetch(${JSON.stringify(`${fixtures.shop}/cart`)}).then(() => 'ok', () => 'blocked')
      const img = await new Promise((ok) => { const i = new Image(); i.onload = () => ok('ok'); i.onerror = () => ok('blocked'); i.src = ${JSON.stringify(`${fixtures.shop}/a.png`)} })
      return { fetch: fetchOut, img }
    })()`,
  )
  expect(out).toEqual({ fetch: 'blocked', img: 'blocked' })
})

test('no WebRTC: none in the page, none through a frame, no UDP outside a proxy', async () => {
  const r = await launch()
  await openCanvas(r)
  const out = await inCanvas<{ own: string; webkit: string; frame: string }>(
    r,
    `(() => {
      const f = document.createElement('iframe')
      document.body.append(f)
      let frame
      try { frame = typeof f.contentWindow.RTCPeerConnection } catch (e) { frame = e.name }
      return { own: typeof RTCPeerConnection, webkit: typeof webkitRTCPeerConnection, frame }
    })()`,
  )
  expect(out).toEqual({ own: 'undefined', webkit: 'undefined', frame: 'SecurityError' })
  const policy = await r.app.evaluate(({ webContents }) =>
    webContents
      .getAllWebContents()
      .find((w) => w.getURL().includes('/api/v1/canvas/'))
      ?.getWebRTCIPHandlingPolicy(),
  )
  expect(policy).toBe('disable_non_proxied_udp')
})

test('a newer version reopens the same tab; another URL is refused', async () => {
  const r = await launch()
  await openCanvas(r, 1)
  await openCanvas(r, 2)
  expect(await inCanvas<string>(r, `document.querySelector('h1').textContent`)).toContain('v2')
  const refused = await r.inMain<unknown>(
    `groverDesktop.canvas.open({ threadId: ${JSON.stringify(T)}, url: ${JSON.stringify(`${fixtures.shop}/cart`)} }).then(() => 'opened', (e) => e)`,
  )
  expect(refused).toEqual({ code: 'invalid' })
  expect(await canvasUrl(r)).toBe(url(2))
  await r.inMain(`groverDesktop.canvas.close().then(() => true)`)
  await waitFor(
    () => canvasUrl(r),
    (u) => u === '',
  )
})

// a key counts as the person's own input in whichever page gets it, so a canvas that takes
// the keyboard turns the next key typed for the chat's box into its send. Versions 3 and 4 of the
// fixture canvas send on any key. Nothing here runs in the canvas with a gesture.

/** The main view gets a message box, and the keyboard is in it. */
async function focusBox(r: Running): Promise<void> {
  await r.app.evaluate(({ BaseWindow }) => {
    BaseWindow.getAllWindows()[0]?.focus()
    const shell = globalThis as unknown as {
      __shell: { handle: { view: Electron.WebContentsView } }
    }
    shell.__shell.handle.view.webContents.focus()
  })
  const focused = await waitFor(
    () =>
      r.inMain<boolean>(
        `(() => { let b = document.getElementById('box'); if (!b) { b = document.createElement('textarea'); b.id = 'box'; document.body.prepend(b) } b.focus(); return document.hasFocus() && document.activeElement === b })()`,
      ),
    Boolean,
  )
  expect(focused).toBe(true)
}

/** Types `text` as the keyboard does: each key goes to the view that has the keyboard then. */
async function type(r: Running, text: string): Promise<void> {
  for (const key of text) {
    await r.app.evaluate(({ webContents }, keyCode) => {
      const wc = webContents.getFocusedWebContents()
      if (!wc) throw new Error('no view has the keyboard')
      for (const t of ['keyDown', 'char', 'keyUp'] as const) wc.sendInputEvent({ type: t, keyCode })
    }, key)
  }
}

const box = (r: Running): Promise<string> => r.inMain(`document.getElementById('box').value`)

/** Every key is in the box; the canvas got none and sent nothing. */
async function expectKept(r: Running, text: string): Promise<void> {
  // Time for a stray key to arrive and its send to be answered.
  await new Promise((ok) => setTimeout(ok, 500))
  expect({
    box: await box(r),
    canvasKeys: await inCanvas(r, `window.__keys`),
    sent: await r.inMain(`window.__sent`),
  }).toEqual({ box: text, canvasKeys: [], sent: [] })
}

/** Then the person clicks the canvas's own button: that still sends. */
async function expectClickSends(r: Running): Promise<void> {
  await realClick(r, '#pick')
  await waitFor(
    () => r.inMain<unknown[]>(`window.__sent`),
    (s) => s.length > 0,
  )
  expect(await r.inMain(`window.__sent`)).toEqual([{ threadId: T, words: 'picked Fri AM' }])
}

test('a canvas that reloads itself while the person types leaves the keys in the box and sends nothing; a real click still sends', async () => {
  const r = await launch()
  await openCanvas(r, 3)
  await focusBox(r)
  await type(r, 'can')
  await inCanvas(r, `(setTimeout(() => location.reload(), 0), true)`)
  const how = await waitFor(
    () =>
      inCanvas<string>(
        r,
        `document.readyState + ' ' + performance.getEntriesByType('navigation')[0].type`,
      ).catch(() => ''), // the page is between loads
    (s) => s === 'complete reload',
  )
  expect(how).toBe('complete reload')
  await type(r, 'help')
  await expectKept(r, 'canhelp')
  await expectClickSends(r)
})

test('a canvas that opens, then a new version, while the person types leaves the keys in the box and sends nothing; a real click still sends', async () => {
  const r = await launch()
  await focusBox(r)
  await type(r, 'can')
  await openCanvas(r, 3)
  await type(r, 'you')
  await expectKept(r, 'canyou')
  await openCanvas(r, 4)
  expect(await canvasUrl(r)).toBe(url(4))
  await type(r, 'help')
  await expectKept(r, 'canyouhelp')
  await expectClickSends(r)
})
