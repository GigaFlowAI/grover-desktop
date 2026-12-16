import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { expect, test, type ElectronApplication } from '@playwright/test'
import type { ActResult, SnapshotResult, TabAction, TabEvent } from '../../../contracts/tabs'
import { LOGIN, startFixtures, type Fixtures } from '../../../../test/fixtures/server'
import { launchApp } from '../../../../test/harness/launch'
import type { TabManager } from '../manager'

// the fixture shop driven
// through the real TabManager in a bare window. Run: xvfb-run -a pnpm --dir apps/desktop test:e2e -- tabs
test.describe.configure({ mode: 'serial' })

declare global {
  // eslint-disable-next-line no-var -- a global declaration
  var __tabs: TabManager
  // eslint-disable-next-line no-var -- a global declaration
  var __events: TabEvent[]
}

let fx: Fixtures
let dir: string
let app: ElectronApplication

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'grover-tabs-e2e-'))
  const out = join(dir, 'main.cjs')
  await build({
    entryPoints: [join(__dirname, 'tabs-main.ts')],
    outfile: out,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    logLevel: 'silent',
  })
  fx = await startFixtures()
  app = await launchApp({ main: out, env: { GROVER_TEST_DIR: dir } })
  await expect.poll(() => app.evaluate(() => globalThis.__tabs !== undefined)).toBe(true)
})

test.afterAll(async () => {
  const proc = app?.process()
  // Electron still writes its user-data folder until the process is gone; removing it earlier
  // fails with ENOTEMPTY. Wait for the exit (a kill after 5 s) before the folder goes.
  const exited =
    proc && proc.exitCode === null && proc.signalCode === null
      ? new Promise<void>((done) => proc.once('exit', () => done()))
      : Promise.resolve()
  const killer = setTimeout(() => proc?.kill('SIGKILL'), 5_000)
  await app?.evaluate(({ app: a }) => a.exit(0)).catch(() => undefined)
  await exited
  clearTimeout(killer)
  await fx?.close()
  // Helper processes (GPU, renderer) can outlive a killed main process for a moment.
  if (dir.startsWith(tmpdir()))
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const open = async (url: string, profile?: 'ephemeral'): Promise<string> => {
  const r = await app.evaluate(
    (_, a) =>
      globalThis.__tabs.open({
        title: 'T',
        url: a.url,
        ...(a.profile ? { profile: a.profile } : {}),
      }),
    { url, profile },
  )
  if (!r.ok) throw new Error(`open ${r.code}`)
  return r.id
}
const act = (id: string, action: TabAction): Promise<ActResult> =>
  app.evaluate((_, a) => globalThis.__tabs.act(a.id, a.action), { id, action })
const snap = async (id: string): Promise<string[]> => {
  const s: SnapshotResult = await app.evaluate((_, i) => globalThis.__tabs.snapshot(i), id)
  if (!s.ok) throw new Error(`snapshot ${s.code}`)
  return s.lines
}
const refOf = (lines: string[], text: string): string => {
  const line = lines.find((l) => l.includes(text) && l.includes('[ref='))
  const m = /\[ref=(e\d+)\]/.exec(line ?? '')
  if (!m?.[1]) throw new Error(`no ref for ${text} in\n${lines.join('\n')}`)
  return m[1]
}
const closeTab = (id: string) => app.evaluate((_, i) => globalThis.__tabs.close(i), id)
const events = () => app.evaluate(() => globalThis.__events)

test('the fixture cart through TabsPort: snapshot, click, read, capture, history', async () => {
  const id = await open(`${fx.shop}/cart`)
  const shown = await app.evaluate(
    (_, i) => globalThis.__tabs.show(i, { x: 10, y: 10, width: 600, height: 400 }),
    id,
  )
  expect(shown).toEqual({ ok: true })
  expect((await app.evaluate(() => globalThis.__tabs.list()))[0]).toMatchObject({
    id,
    shown: true,
    url: `${fx.shop}/cart`,
  })

  let lines = await snap(id)
  expect(lines).toContain('  - heading "Cart"')
  const apple = refOf(lines, 'Add Apple')
  expect(await act(id, { type: 'click', ref: apple })).toMatchObject({ ok: true })
  expect(fx.state.cart).toEqual(['Apple'])
  // the click made the old snapshot stale; no input goes out on an old ref
  expect(await act(id, { type: 'click', ref: apple })).toMatchObject({
    ok: false,
    code: 'stale_ref',
  })
  expect(fx.state.cart).toEqual(['Apple'])

  expect(await act(id, { type: 'read' })).toMatchObject({
    ok: true,
    data: expect.stringContaining('1 items'),
  })
  lines = await snap(id)
  await act(id, { type: 'click', ref: refOf(lines, 'Checkout') })
  expect(await act(id, { type: 'wait_for', text: 'items to buy' })).toMatchObject({ ok: true })
  expect(await act(id, { type: 'wait_for', text: 'never there', timeoutMs: 300 })).toMatchObject({
    ok: false,
    code: 'timeout',
  })
  expect(await act(id, { type: 'history', step: 'back' })).toMatchObject({
    ok: true,
    url: `${fx.shop}/cart`,
  })

  const shot = await app.evaluate(
    (_, i) => globalThis.__tabs.capture(i, { quality: 70, maxWidth: 800, maxBytes: 500_000 }),
    id,
  )
  expect(shot).toMatchObject({ ok: true })
  if (!shot.ok) return
  expect(Buffer.from(shot.jpeg, 'base64').subarray(0, 2).toString('hex')).toBe('ffd8')
  expect(shot.width).toBeGreaterThan(100)

  await app.evaluate((_, i) => globalThis.__tabs.hide(i), id)
  // a hidden tab keeps running and still answers, and can be captured
  expect(await act(id, { type: 'read' })).toMatchObject({ ok: true })
  const hidden = await app.evaluate(
    (_, i) => globalThis.__tabs.capture(i, { quality: 60, maxWidth: 400, maxBytes: 200_000 }),
    id,
  )
  expect(hidden).toMatchObject({ ok: true })
  await closeTab(id)
})

test('a typed password is masked in the answer and in the next snapshot', async () => {
  const id = await open(`${fx.shop}/login`)
  const lines = await snap(id)
  expect(
    await act(id, { type: 'type', ref: refOf(lines, 'User'), text: LOGIN.user }),
  ).toMatchObject({
    ok: true,
    data: LOGIN.user,
  })
  const pw = await act(id, { type: 'type', ref: refOf(lines, 'Password'), text: LOGIN.password })
  expect(pw).toMatchObject({ ok: true, data: '•••' })
  expect(JSON.stringify(await snap(id))).not.toContain(LOGIN.password)
  await closeTab(id)
})

test('the host profile is shared by tabs; an ephemeral tab is its own', async () => {
  const a = await open(`${fx.shop}/login`)
  const lines = await snap(a)
  await act(a, { type: 'type', ref: refOf(lines, 'User'), text: LOGIN.user })
  await act(a, { type: 'type', ref: refOf(lines, 'Password'), text: LOGIN.password, submit: true })
  expect(await act(a, { type: 'wait_for', url: '/account' })).toMatchObject({ ok: true })

  const b = await open(`${fx.shop}/account`)
  expect(await act(b, { type: 'read' })).toMatchObject({
    data: expect.stringContaining('Signed in as host'),
  })
  const e = await open(`${fx.shop}/account`, 'ephemeral')
  expect(await act(e, { type: 'read' })).toMatchObject({
    data: expect.stringContaining('Signed out'),
  })
  for (const id of [a, b, e]) await closeTab(id)
})

test('a page cannot open a tab of its own', async () => {
  const id = await open(`${fx.shop}/cart`)
  const before = await app.evaluate(({ webContents }) => webContents.getAllWebContents().length)
  await app.evaluate(({ webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/cart'))
    void wc?.executeJavaScript(`window.open('about:blank#x')`)
  })
  await new Promise((r) => setTimeout(r, 400))
  expect(await app.evaluate(() => globalThis.__tabs.list())).toHaveLength(1)
  expect(await app.evaluate(({ webContents }) => webContents.getAllWebContents().length)).toBe(
    before,
  )
  await closeTab(id)
})

test('the 9th open is busy', async () => {
  const ids: string[] = []
  for (let i = 0; i < 8; i++) ids.push(await open(`${fx.shop}/cart?n=${i}`))
  const ninth = await app.evaluate(() =>
    globalThis.__tabs.open({ title: 'ninth', url: 'http://127.0.0.1:1/' }),
  )
  expect(ninth).toEqual({ ok: false, code: 'busy' })
  await closeTab(ids[0] as string)
  expect((await open(`${fx.shop}/cart?n=9`)).length).toBeGreaterThan(0)
  for (const t of await app.evaluate(() => globalThis.__tabs.list())) await closeTab(t.id)
})

test('DevTools detaches the agent and the tab fails debugger_detached', async () => {
  const id = await open(`${fx.shop}/cart`)
  await snap(id)
  await app.evaluate(({ webContents }) => {
    webContents
      .getAllWebContents()
      .find((w) => w.getURL().includes('/cart'))
      ?.openDevTools({ mode: 'detach' })
  })
  await expect
    .poll(async () => (await events()).filter((e) => e.type === 'failed' && e.id === id))
    .toEqual([{ type: 'failed', id, reason: 'debugger_detached' }])
  expect(await app.evaluate((_, i) => globalThis.__tabs.snapshot(i), id)).toEqual({
    ok: false,
    code: 'not_found',
  })
})

test('a crashed renderer fails the tab pane_crashed', async () => {
  const id = await open(`${fx.shop}/cart`)
  await app.evaluate(({ webContents }) => {
    webContents
      .getAllWebContents()
      .find((w) => w.getURL().includes('/cart'))
      ?.forcefullyCrashRenderer()
  })
  await expect
    .poll(async () => (await events()).filter((e) => e.type === 'failed' && e.id === id))
    .toEqual([{ type: 'failed', id, reason: 'pane_crashed' }])
  expect(await app.evaluate((_, i) => globalThis.__tabs.act(i, { type: 'read' }), id)).toEqual({
    ok: false,
    code: 'not_found',
  })
})
