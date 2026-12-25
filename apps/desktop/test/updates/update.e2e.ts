import { expect, test } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { UpdateState } from '../../src/contracts/update'
import type { UpdatesTestInstall } from '../../src/main/updates/updates'
import { bundleShell, startFixtures, startShell, waitFor, type Running } from '../shell/helpers'
import type { Fixtures } from '../fixtures/server'
import { fakeMac, type FakeMac, type PretendApp } from './fake-mac'

// the update, in the real app, against a local
// release server shaped like GitHub's pages. macOS's own tools are stand-ins (fake-mac.ts); what
// they really do is the Mac checklist in status/phases/024.md.

let mainJs: string
let fixtures: Fixtures
let mac: FakeMac
let server: Server
let releases: string
let userData: string
let running: Running | null = null
/** What GitHub's pages answer. */
const github = {
  latest: '1.1.0',
  notes: null as string | null,
  notesFail: 0,
  asked: [] as string[],
}

test.beforeAll(async () => {
  mainJs = await bundleShell('update-test-main', 'test/updates/update-main.ts')
  fixtures = await startFixtures()
})
test.afterAll(() => fixtures.close())

test.beforeEach(async () => {
  mac = fakeMac()
  mac.install({ version: '1.0.0' })
  userData = mkdtempSync(join(tmpdir(), 'grover-update-e2e-'))
  Object.assign(github, { latest: '1.1.0', notes: null, notesFail: 0, asked: [] })
  server = createServer((req, res) => {
    const path = req.url ?? ''
    github.asked.push(`${req.method ?? ''} ${path}`)
    const file = /^\/releases\/download\/v[\d.]+\/(.+)$/.exec(path)?.[1]
    if (path === '/releases/latest')
      return void res.writeHead(302, { location: `${releases}/tag/v${github.latest}` }).end()
    if (file === 'whats-new.json' && github.notesFail > 0) {
      github.notesFail--
      return void res.writeHead(503).end()
    }
    if (file === 'whats-new.json' && github.notes) return void res.writeHead(200).end(github.notes)
    if (file?.startsWith('Grover-mac.zip'))
      return void res.writeHead(200).end(readFileSync(join(mac.release, file)))
    res.writeHead(404).end()
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  releases = `http://127.0.0.1:${(server.address() as AddressInfo).port}/releases`
})
test.afterEach(async () => {
  await running?.close()
  running = null
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
  rmSync(userData, { recursive: true, force: true })
  mac.close()
})

/** Opens the app at `version`, on this test's data folder (so a second open is the same app). */
async function open(version = '1.0.0', sessions = '', tab = ''): Promise<Running> {
  const install: UpdatesTestInstall = {
    releases,
    scripts: mac.scripts,
    dir: mac.applications,
    env: {
      ...mac.env,
      FAKE_STATE: join(userData, 'update'),
      GROVER_INSTALL_BASE: `${releases}/download/v1.1.0`,
    },
    everyMs: 500,
  }
  running = await startShell(
    mainJs,
    {
      GROVER_TEST_VERSION: version,
      GROVER_TEST_UPDATE: JSON.stringify(install),
      GROVER_TEST_SESSIONS: sessions,
      GROVER_TEST_TAB: tab,
    },
    fixtures,
    userData,
  )
  const r = running
  await waitFor(
    () => r.inMain<boolean>(`typeof groverDesktop === 'object'`).catch(() => false),
    Boolean,
  )
  return r
}
const show = (r: Running): Promise<UpdateState> =>
  r.inMain<UpdateState>(`groverDesktop.update.show(true)`)
const shows = (r: Running, state: UpdateState['state']): Promise<UpdateState> =>
  waitFor(
    () => show(r),
    (s) => s.state === state,
    20_000,
  )
const publish = (a: PretendApp, changes?: string[]): void => {
  mac.publish(a)
  if (changes) github.notes = JSON.stringify({ version: a.version, changes })
}
/** Update now, then the restart; resolves when the app has quit. */
async function update(r: Running): Promise<void> {
  await shows(r, 'available')
  await r.inMain(`groverDesktop.update.start()`)
  await shows(r, 'ready')
  const quit = new Promise<void>((resolve) => r.app.once('close', () => resolve()))
  void r
    .inMain(`groverDesktop.update.restart({ stopSessions: false, closeTabs: false })`)
    .catch(() => undefined)
  await quit
}

test('a newer release: offered with its words, made ready while the app runs, installed and opened', async () => {
  publish({ version: '1.1.0' }, ['Chats open faster.', '<img src=x> stays words.'])
  const r = await open()
  // The page hears about it by itself, and nothing was asked before it said it draws the button.
  expect(github.asked).toEqual([])
  const heard = r.inMain<UpdateState>(
    `new Promise((done) => { groverDesktop.update.onChange(done); groverDesktop.update.show(true) })`,
  )
  expect(await heard).toEqual({
    state: 'available',
    version: '1.1.0',
    changes: ['Chats open faster.', '<img src=x> stays words.'],
  })
  await update(r)
  expect(mac.log()).not.toContain('open 1.0.0')
  await waitFor(
    () => Promise.resolve(mac.files()),
    (f) => f.length === 1 && mac.installed() === '1.1.0',
    20_000,
  )
  expect(mac.installed()).toBe('1.1.0')
  expect(mac.log()).toContain('open 1.1.0')
  // The new version finds nothing newer and nothing to say.
  const next = await open('1.1.0')
  await show(next)
  await new Promise((d) => setTimeout(d, 1200))
  expect(await show(next)).toEqual({ state: 'none' })
})

test('a failed request for the notes: offered without them, then they appear by themselves', async () => {
  publish({ version: '1.1.0' }, ['Chats open faster.'])
  github.notesFail = 1
  const r = await open()
  expect(await shows(r, 'available')).toMatchObject({ changes: [] })
  // The page only listens: no look, press or reload brings them.
  const heard = r.inMain<UpdateState>(
    `new Promise((done) => { groverDesktop.update.onChange(done) })`,
  )
  expect(await heard).toEqual({
    state: 'available',
    version: '1.1.0',
    changes: ['Chats open faster.'],
  })
})

test('the notes never load: the update still installs and opens', async () => {
  publish({ version: '1.1.0' }, ['Chats open faster.'])
  github.notesFail = Infinity
  const r = await open()
  expect(await shows(r, 'available')).toMatchObject({ changes: [] })
  await update(r)
  await waitFor(
    () => Promise.resolve(mac.files()),
    (f) => f.length === 1 && mac.installed() === '1.1.0',
    20_000,
  )
  expect(mac.log()).toContain('open 1.1.0')
})

for (const [what, latest] of [
  ['the same', '1.0.0'],
  ['an older', '0.9.0'],
] as const)
  test(`${what} release is never offered`, async () => {
    github.latest = latest
    const r = await open()
    await show(r)
    await waitFor(
      () => Promise.resolve(github.asked.length),
      (n) => n > 0,
    )
    await new Promise((d) => setTimeout(d, 500))
    expect(await show(r)).toEqual({ state: 'none' })
    expect(await r.inMain(`groverDesktop.update.start()`)).toEqual({ state: 'none' })
    expect(mac.installed()).toBe('1.0.0')
  })

test('offline at the check: nothing is said; offline at the download: the app says so and runs on', async () => {
  const r = await open()
  publish({ version: '1.1.0' })
  await shows(r, 'available')
  server.closeAllConnections()
  await new Promise((d) => server.close(d))
  await r.inMain(`groverDesktop.update.start()`)
  expect(await shows(r, 'failed')).toMatchObject({ why: 'download', afterRestart: false })
  expect(mac.installed()).toBe('1.0.0')
  await r.close()
  const again = await open()
  await show(again)
  await new Promise((d) => setTimeout(d, 500))
  expect(await show(again)).toEqual({ state: 'none' })
})

test('a download that does not match its checksum is not installed', async () => {
  publish({ version: '1.1.0' })
  writeFileSync(join(mac.release, 'Grover-mac.zip.sha256'), `${'0'.repeat(64)}  Grover-mac.zip\n`)
  const r = await open()
  await shows(r, 'available')
  await r.inMain(`groverDesktop.update.start()`)
  expect(await shows(r, 'failed')).toMatchObject({ why: 'checksum', changes: [] })
  expect(
    await r.inMain(`groverDesktop.update.restart({ stopSessions: true, closeTabs: false })`),
  ).toEqual({
    answer: 'not_ready',
  })
  expect(mac.files()).toEqual(['Grover.app'])
})

test('a new version that will not open: the old one is back and says why', async () => {
  publish({ version: '1.1.0', marks: ['dies'] })
  await update(await open())
  await waitFor(
    () => Promise.resolve(mac.log()),
    (l) => l.includes('open 1.0.0'),
    20_000,
  )
  expect(mac.installed()).toBe('1.0.0')
  const back = await open()
  expect(await shows(back, 'failed')).toMatchObject({ why: 'open', afterRestart: true })
  // Once: the reason is not on the disk any more, and Update now can be tried again.
  expect(await back.inMain(`groverDesktop.update.start()`)).toMatchObject({ state: 'preparing' })
})

test('agent sessions running here are named before anything stops', async () => {
  publish({ version: '1.1.0' })
  const r = await open('1.0.0', 'a,b')
  await shows(r, 'available')
  await r.inMain(`groverDesktop.update.start()`)
  await shows(r, 'ready')
  expect(
    await r.inMain(`groverDesktop.update.restart({ stopSessions: false, closeTabs: false })`),
  ).toEqual({
    answer: 'sessions',
    running: 2,
  })
  expect(await show(r)).toMatchObject({ state: 'ready' })
  expect(mac.installed()).toBe('1.0.0')
})

test('a work tab that is not on screen is named before anything closes', async () => {
  publish({ version: '1.1.0' })
  const r = await open('1.0.0', '', 'https://orders.example.com/')
  await shows(r, 'available')
  await r.inMain(`groverDesktop.update.start()`)
  await shows(r, 'ready')
  const ask = `groverDesktop.update.restart({ stopSessions: false, closeTabs: false })`
  expect(await r.inMain(ask)).toEqual({ answer: 'tabs' })
  expect(await show(r)).toMatchObject({ state: 'ready' })
  expect(mac.installed()).toBe('1.0.0')
})

test('another view on the app’s own origin, and a frame in the page, are refused', async () => {
  publish({ version: '1.1.0' })
  const r = await open()
  await shows(r, 'available')
  const asked = await waitFor(
    () =>
      r.app
        .evaluate(() => {
          const s = globalThis as unknown as { __shell: { probe: Electron.WebContentsView } }
          return s.__shell.probe.webContents.executeJavaScript(
            `Promise.all([['show', { on: true }], ['start', undefined], ['restart', { stopSessions: true, closeTabs: false }]]
              .map(([m, a]) => probe.invoke('grover:update.' + m + '@1', a)))`,
          ) as Promise<unknown[]>
        })
        .catch(() => []),
    (a) => a.length === 3,
  )
  expect(asked).toEqual([{ code: 'origin' }, { code: 'origin' }, { code: 'origin' }])
  const inFrame = await r.inMain<string>(`new Promise((done) => {
    const f = document.createElement('iframe')
    f.onload = () => done(typeof f.contentWindow.groverDesktop)
    f.src = '/'
    document.body.append(f)
  })`)
  expect(inFrame).toBe('undefined')
  expect(await show(r)).toMatchObject({ state: 'available' })
  expect(mac.files()).toEqual(['Grover.app'])
})
