import { createServer } from 'node:http'
import { expect, test } from '@playwright/test'
import { BRIDGE_VERSION, CAPABILITIES } from '../../src/contracts/bridge'
import {
  bundleShell,
  freePort,
  screenshot,
  secondLaunch,
  startFixtures,
  startShell,
  waitFor,
  type Running,
} from './helpers'
import type { Fixtures } from '../fixtures/server'

// The real shell on the fixture origin, under xvfb.
let mainJs = ''
let fixtures: Fixtures
let running: Running | null = null

type Main = { __shell: Record<string, never> }
/* eslint-disable @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- a spec-only probe: runs a snippet in the main process beside `globalThis.__shell` */
const shellOf = <T>(run: Running, fn: string): Promise<T> =>
  run.app.evaluate(
    (_e, f) => new Function('s', `return (${f})(s)`)((globalThis as unknown as Main).__shell),
    fn,
  ) as Promise<T>

/* eslint-enable @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */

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

const launch = async (env: Record<string, string> = {}, page = '/'): Promise<Running> => {
  running = await startShell(mainJs, env, fixtures)
  await waitFor(
    () => running!.mainUrl(),
    (u) => u.startsWith(fixtures.grover),
  )
  if (page !== '/') {
    await running.inMain(`location.href = ${JSON.stringify(page)}`)
    await waitFor(
      () => running!.mainUrl(),
      (u) => u.endsWith(page),
    )
  }
  return running
}

test('the main view loads the fixture origin unchanged, on persist:grover-app', async () => {
  const r = await launch()
  expect(await r.mainUrl()).toBe(`${fixtures.grover}/`)
  const dom = await r.inMain<{ head: string[]; scripts: number; styles: number }>(
    `({ head: [...document.head.children].map((e) => e.tagName), scripts: document.scripts.length, styles: document.querySelectorAll('style, link[rel=stylesheet]').length })`,
  )
  expect(dom).toEqual({ head: ['META', 'TITLE'], scripts: 0, styles: 0 })
  const samePartition = await shellOf<boolean>(
    r,
    `(s) => { const { session } = s; const wc = s.handle.view.webContents; return wc.session === session.fromPartition('persist:grover-app') && wc.session !== session.defaultSession }`,
  )
  expect(samePartition).toBe(true)
  screenshot('01-main-view')
})

test('window.groverDesktop on the Grover origin', async () => {
  const r = await launch({}, '/canvas')
  const api = await r.inMain<string>(
    `JSON.stringify({ v: groverDesktop.bridge.version, caps: groverDesktop.capabilities, tabs: groverDesktop.supports('tabs@1'), nope: groverDesktop.supports('tabs@2'), status: await groverDesktop.device.status() })`,
  )
  expect(JSON.parse(api)).toEqual({
    v: BRIDGE_VERSION,
    caps: [...CAPABILITIES],
    tabs: true,
    nope: false,
    status: { paired: true, connected: true, deviceId: 'dev_e2e' },
  })
  await expect(r.inMain<string>(`document.getElementById('status').textContent`)).resolves.toBe(
    `bridge ${BRIDGE_VERSION}`,
  )
})

test('a view that is not the main view is refused, even on the Grover origin', async () => {
  const r = await launch()
  await waitFor(
    () => shellOf<string>(r, `(s) => s.probe.webContents.getURL()`),
    (u) => u.startsWith(fixtures.grover),
  )
  for (const [channel, args] of [
    ['grover:tabs.list@1', undefined],
    ['grover:device.status@1', undefined],
    ['grover:tabs.show@1', { id: 't1', rect: { x: 0, y: 0, width: 50, height: 50 } }],
  ] as const) {
    const out = await r.app.evaluate(
      (_e, a) =>
        (
          globalThis as unknown as {
            __shell: { probe: { webContents: { executeJavaScript(c: string): Promise<unknown> } } }
          }
        ).__shell.probe.webContents.executeJavaScript(
          `window.probe.invoke(${JSON.stringify(a.channel)}, ${JSON.stringify(a.args ?? null)}).then((v) => JSON.stringify(v))`,
        ),
      { channel, args },
    )
    expect(JSON.parse(out as string)).toEqual({ code: 'origin' })
  }
  expect(await shellOf<string | null>(r, `(s) => (s.tabs.shown() ? 'shown' : null)`)).toBeNull()
})

test('a fake tab placed over the fixture /canvas page, hidden on navigation', async () => {
  const r = await launch({}, '/canvas')
  await waitFor(
    () => r.inMain<number>(`document.querySelectorAll('#tabs li').length`),
    (n) => n === 2,
  )
  await r.inMain(`document.querySelector('[data-tab="t1"] button').click()`)
  const bounds = await waitFor(
    () =>
      shellOf<{ x: number; y: number; width: number; height: number } | null>(
        r,
        `(s) => s.tabs.shown()?.rect ?? null`,
      ),
    (b) => b !== null,
  )
  const slot = await r.inMain<{ x: number; y: number; width: number; height: number }>(
    `(() => { const b = document.getElementById('slot').getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) } })()`,
  )
  expect(bounds).toEqual(slot) // zoom 1: the rect is the slot's
  await waitFor(
    () => r.inMain<string>(`document.getElementById('tabs').textContent`),
    (t) => t.includes('(shown)'),
  )
  screenshot('03-fake-tab-over-canvas')

  // the page re-sends `show` on resize. A zoom change fires one: at 1.5 the rect it sends
  // is scaled past the slot, and back at 1 it is the slot again.
  await shellOf(r, `(s) => s.handle.view.webContents.setZoomFactor(1.5)`)
  const resent = await waitFor(
    () => shellOf<{ width: number } | null>(r, `(s) => s.tabs.shown()?.rect ?? null`),
    (b) => (b?.width ?? 0) > slot.width,
  )
  expect(resent?.width ?? 0).toBeGreaterThan(slot.width)
  await shellOf(r, `(s) => s.handle.view.webContents.setZoomFactor(1)`)
  expect(
    await waitFor(
      () => shellOf<typeof slot | null>(r, `(s) => s.tabs.shown()?.rect ?? null`),
      (b) => b?.width === slot.width && b?.height === slot.height,
    ),
  ).toEqual(slot)

  // A late resize would re-send `show` over the steps below. Hide through the page first so it
  // stops placing (its `current` is null) and the steps below drive the bridge alone.
  await r.inMain(`document.querySelectorAll('[data-tab="t1"] button')[1].click()`)
  await waitFor(
    () => shellOf<unknown>(r, `(s) => s.tabs.shown()`),
    (v) => v === null,
  )

  // zoom scales the rect (the page has stopped placing; the bridge is driven by hand).
  await shellOf(r, `(s) => s.handle.view.webContents.setZoomFactor(1.5)`)
  await r.inMain(`groverDesktop.tabs.show('t1', { x: 10, y: 20, width: 100, height: 50 })`)
  const scaled = await waitFor(
    () => shellOf<{ x: number; width: number } | null>(r, `(s) => s.tabs.shown()?.rect ?? null`),
    (b) => b?.width === 150,
  )
  expect(scaled).toMatchObject({ x: 15, y: 30, width: 150, height: 75 })
  await shellOf(r, `(s) => s.handle.view.webContents.setZoomFactor(1)`)

  // a rect with no area hides.
  await r.inMain(`groverDesktop.tabs.show('t1', { x: 10, y: 20, width: 0, height: 50 })`)
  expect(
    await waitFor(
      () => shellOf<unknown>(r, `(s) => s.tabs.shown()`),
      (v) => v === null,
    ),
  ).toBeNull()

  // hide keeps the tab listed.
  await r.inMain(`groverDesktop.tabs.show('t2', { x: 10, y: 20, width: 100, height: 50 })`)
  await waitFor(
    () => shellOf<string | undefined>(r, `(s) => s.tabs.shown()?.id`),
    (id) => id === 't2',
  )
  await r.inMain(`groverDesktop.tabs.hide('t2')`)
  expect(await shellOf<unknown>(r, `(s) => s.tabs.shown()`)).toBeNull()
  expect(await r.inMain<number>(`(await groverDesktop.tabs.list()).length`)).toBe(2)
})

test('a main-frame navigation or reload hides every shown tab', async () => {
  const r = await launch({}, '/canvas')
  for (const leave of [`location.href = '/'`, `location.reload()`]) {
    await r.inMain(`groverDesktop.tabs.show('t1', { x: 10, y: 20, width: 100, height: 50 })`)
    await waitFor(
      () => shellOf<string | undefined>(r, `(s) => s.tabs.shown()?.id`),
      (id) => id === 't1',
    )
    await r.inMain(leave).catch(() => undefined)
    expect(
      await waitFor(
        () => shellOf<unknown>(r, `(s) => s.tabs.shown()`),
        (v) => v === null,
      ),
    ).toBeNull()
    expect(await shellOf<number>(r, `(s) => s.handle.window.contentView.children.length`)).toBe(1) // only the main view
    await r.inMain(`location.href = '/canvas'`)
    await waitFor(
      () => r.mainUrl(),
      (u) => u.endsWith('/canvas'),
    )
    await waitFor(
      () => r.inMain<string>(`document.readyState`),
      (s) => s === 'complete',
    )
  }
})

test('a page leaving the Grover origins is cancelled', async () => {
  const r = await launch()
  await r.inMain(`location.href = ${JSON.stringify(`${fixtures.shop}/cart`)}`)
  await new Promise((res) => setTimeout(res, 800))
  expect(await r.mainUrl()).toBe(`${fixtures.grover}/`)
  await r.inMain(`location.href = 'file:///etc/hostname'`)
  await new Promise((res) => setTimeout(res, 500))
  expect(await r.mainUrl()).toBe(`${fixtures.grover}/`)
})

/**
 * Google as the main view would meet it, with no network: its sign-in page sends the browser on to
 * YouTube's cookie hop, as Google does after a sign-in, and that hop to the consent page. Records
 * what the shell hands to the system browser instead of opening one.
 */
const standInGoogle = (r: Running): Promise<void> =>
  r.app.evaluate(({ session, shell }) => {
    const g = globalThis as unknown as { __opened: string[] }
    g.__opened = []
    shell.openExternal = (u: string) => {
      g.__opened.push(u)
      return Promise.resolve()
    }
    session.fromPartition('persist:grover-app').protocol.handle('https', (q) => {
      const next = q.url.startsWith('https://accounts.google.com/o/oauth2/')
        ? 'https://accounts.youtube.com/accounts/SetSID?ssdc=1&sidt=one-use'
        : null
      return new Response(
        next ? `<script>location.href = ${JSON.stringify(next)}</script>` : '<p>page</p>',
        { headers: { 'content-type': 'text/html' } },
      )
    })
  })
const opened = (r: Running): Promise<string[]> =>
  r.app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)

test('a sign-in that leaves Grover opens in the system browser from its first page, never part-way', async () => {
  const first = `https://accounts.google.com/o/oauth2/v2/auth?state=s1`
  const r = await launch()
  await standInGoogle(r)
  for (const leave of [
    `location.href = ${JSON.stringify(first)}`,
    // Connect: Grover's own route answers a redirect to Google (cancelled before it loads).
    `location.href = '/leave?to=${encodeURIComponent(first)}'`,
    `window.open(${JSON.stringify(first)})`,
  ]) {
    await r.inMain(leave)
    await waitFor(
      () => opened(r),
      (u) => u.length > 0,
    )
    await new Promise((res) => setTimeout(res, 500))
    expect(await opened(r)).toEqual([first])
    expect(await r.mainUrl()).toBe(`${fixtures.grover}/`) // the page the person was on stays
    expect(await r.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length)).toBe(1)
    await r.app.evaluate(() => Object.assign(globalThis, { __opened: [] }))
  }
})

test('no server shows the offline page; Try again loads it when it is back', async () => {
  const port = await freePort()
  running = await startShell(mainJs, { GROVER_DESKTOP_ORIGIN: `http://127.0.0.1:${port}` })
  const url = await waitFor(
    () => running!.mainUrl(),
    (u) => u.endsWith('offline.html'),
  )
  expect(url).toMatch(/^file:\/\/.*\/static\/offline\.html$/)
  const page = await running.inMain<string>(
    `JSON.stringify({ title: document.title, retry: !!document.getElementById('retry'), offline: typeof window.groverOffline, bridge: typeof window.groverDesktop })`,
  )
  expect(JSON.parse(page)).toEqual({
    title: 'Grover is offline',
    retry: true,
    offline: 'object',
    bridge: 'undefined',
  })
  screenshot('02-offline-page')

  const server = createServer((_q, res) =>
    res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Back</title><p>back</p>'),
  )
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r))
  try {
    await running.inMain(`document.getElementById('retry').click()`)
    expect(
      await waitFor(
        () => running!.mainUrl(),
        (u) => u.startsWith('http://'),
      ),
    ).toBe(`http://127.0.0.1:${port}/`)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
})

test('a second launch forwards its link; a foreign link does nothing', async () => {
  const r = await launch()
  expect(await secondLaunch(r, 'grover://open?path=//evil.test/x')).not.toBeNull()
  expect(await secondLaunch(r, 'grover://open?path=https://evil.test/')).not.toBeNull()
  expect(await secondLaunch(r, 'grover://bogus?x=1')).not.toBeNull()
  expect(await r.mainUrl()).toBe(`${fixtures.grover}/`)
  await secondLaunch(r, 'grover://open?path=/canvas')
  expect(
    await waitFor(
      () => r.mainUrl(),
      (u) => u.endsWith('/canvas'),
    ),
  ).toBe(`${fixtures.grover}/canvas`)
  expect(await r.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length)).toBe(1)
})
