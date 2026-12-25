import { build } from 'esbuild'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { screenshot, startFixtures, startShell, waitFor, type Running } from '../shell/helpers'
import type { Fixtures } from '../fixtures/server'

// `setup@1` in the real shell, under xvfb. The Messages
// part is a fake (no Messages, Contacts or permissions on this machine); GROVER_E2E_PLATFORM picks
// which providers the real registry loads, so a Linux box shows both the macOS steps and the
// "absent, not denied" Linux bridge.

const root = join(__dirname, '..', '..')
let mainJs = ''
let fixtures: Fixtures
let running: Running | null = null
const V = 'v'.repeat(43)

test.beforeAll(async () => {
  await build({
    absWorkingDir: root,
    entryPoints: { 'setup-test-main': 'test/setup/setup-main.ts', preload: 'src/preload/index.ts' },
    outdir: 'dist',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    conditions: ['source', 'module'],
    logLevel: 'error',
  })
  mainJs = join(root, 'dist', 'setup-test-main.js')
  fixtures = await startFixtures()
})
test.afterAll(async () => {
  await fixtures.close()
})
test.afterEach(async () => {
  await running?.close()
  running = null
})

type Setup = {
  __setup: {
    part: { calls: string[]; grant(p: string): void; set(o: Record<string, unknown>): void }
    opened: string[]
    pairs: string[]
    probe: { webContents: { executeJavaScript(c: string): Promise<unknown>; getURL(): string } }
  }
}
/* eslint-disable @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- a spec-only probe: runs a snippet in the main process beside `globalThis.__setup` */
const inSetup = <T>(r: Running, fn: string): Promise<T> =>
  r.app.evaluate(
    (_e, f) => new Function('s', `return (${f})(s)`)((globalThis as unknown as Setup).__setup),
    fn,
  ) as Promise<T>
/* eslint-enable @typescript-eslint/no-implied-eval, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */

const launch = async (platform: 'macos' | 'linux', page = '/desktop/start'): Promise<Running> => {
  running = await startShell(mainJs, { GROVER_E2E_PLATFORM: platform }, fixtures)
  await waitFor(
    () => running!.mainUrl(),
    (u) => u.startsWith(fixtures.grover),
  )
  await running.inMain(`location.href = ${JSON.stringify(page)}`)
  await waitFor(
    () => running!.mainUrl(),
    (u) => u.endsWith(page),
  )
  return running
}
const textOf = (r: Running): Promise<string> => r.inMain<string>('document.body.innerText')
const click = (r: Running, id: string): Promise<unknown> =>
  r.inMain(`document.getElementById(${JSON.stringify(id)}).click()`)
const until = (r: Running, words: string): Promise<string> =>
  waitFor(
    () => textOf(r),
    (t) => t.includes(words),
  )

test('setup@1 answers the main view only; on Linux it has no texts', async () => {
  const r = await launch('linux')
  const api = await r.inMain<{ keys: string[]; status: unknown; caps: string[] }>(
    `({ keys: Object.keys(groverDesktop.setup).sort(), status: await groverDesktop.setup.status(), caps: groverDesktop.capabilities })`,
  )
  expect(api.caps).toContain('setup@1')
  // Claude Code's setup is part of setup@1 on every platform.
  expect(api.keys).toEqual(['claude', 'pair', 'signIn', 'status'])
  expect(api.status).toEqual({ paired: false })

  // another view on the Grover origin is not the main view: every setup channel refuses it.
  await waitFor(
    () => inSetup<string>(r, `(s) => s.probe.webContents.getURL()`),
    (u) => u.startsWith(fixtures.grover),
  )
  for (const [channel, args] of [
    ['grover:setup.status@1', null],
    ['grover:setup.pair@1', { link: `grover://pair?code=ABCDEFGH&host=x&verifier=${V}` }],
    ['grover:setup.signIn@1', null],
    ['grover:setup.textsEnable@1', null],
    ['grover:setup.claudeCheck@1', null],
    ['grover:setup.claudeUse@1', { path: '/Users/avery/.local/bin/claude' }],
  ] as const) {
    const out = await inSetup<string>(
      r,
      `(s) => s.probe.webContents.executeJavaScript('window.probe.invoke(${JSON.stringify(channel)}, ${JSON.stringify(args).replace(/'/g, "\\'")}).then((v) => JSON.stringify(v))')`,
    )
    expect(JSON.parse(out)).toEqual({ code: 'origin' })
  }

  // a link for another host never reaches the device.
  const wrong = await r.inMain(
    `groverDesktop.setup.pair('grover://pair?code=ABCDEFGH&host=evil.test&verifier=${V}')`,
  )
  expect(wrong).toEqual({ ok: false, why: 'wrong_host' })
  expect(await inSetup<string[]>(r, `(s) => s.pairs`)).toEqual([])

  // Connect pairs in one tap; Linux shows browser tabs and no texts row.
  await until(r, 'Connect this computer')
  await click(r, 'connect')
  const text = await until(r, 'What Grover can do')
  expect(text).toContain('Browser tabs')
  expect(text).not.toContain('Texts')
  expect(await inSetup<string[]>(r, `(s) => s.pairs`)).toHaveLength(1)
  screenshot('setup-linux-what-grover-can-do')
})

test('the texts steps on a Mac, one at a time, with the drag tile', async () => {
  const r = await launch('macos')
  expect(await r.inMain<string[]>(`Object.keys(groverDesktop.setup.texts).sort()`)).toEqual([
    'checkAutomation',
    'disable',
    'enable',
    'pause',
    'showExclusions',
  ])
  await until(r, 'Connect this computer')
  screenshot('setup-01-connect')

  await click(r, 'connect')
  await until(r, 'Turn on texts')
  screenshot('setup-02-what-grover-can-do')

  await click(r, 'turnon')
  const fda = await until(r, 'Let Grover read your texts')
  expect(fda).toContain('Texts, step 1 of 2')
  expect(fda).toContain('Drag this tile into Full Disk Access')
  expect(fda).toContain('If macOS asks, click Quit & Reopen.')
  expect(fda).not.toContain('from Applications')
  expect(await r.inMain<string>(`document.getElementById('tile').innerText`)).toContain('Grover')
  screenshot('setup-03-full-disk-access')

  // Open System Settings opens the Full Disk Access pane, and nothing else.
  await click(r, 'go')
  await waitFor(
    () => inSetup<string[]>(r, `(s) => s.opened`),
    (o) => o.length === 1,
  )
  expect(await inSetup<string[]>(r, `(s) => s.opened`)).toEqual([
    'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
  ])

  // 60 s later with no grant, the step says it is still waiting. The app's own grant
  // (`extraGrant`) is the one that works (macOS credits the part's access to the app): no words.
  await r.inMain(`window.__setOpenedAt(Date.now() - 61000)`)
  await inSetup(r, `(s) => s.part.set({ extraGrant: true })`)
  const hinted = await until(r, 'Still waiting?')
  expect(hinted).toContain(
    'Still waiting? Drag the Grover tile from this window into the list, then turn it on.',
  )
  expect(hinted).not.toContain('added twice')
  screenshot('setup-04-full-disk-access-hints')

  // granting moves to the next step by itself (the live check).
  await inSetup(r, `(s) => { s.part.set({ extraGrant: false }); s.part.grant('full_disk_access') }`)
  const auto = await until(r, 'Let Grover use Messages')
  expect(auto).toContain('Texts, step 2 of 2')
  expect(auto).toContain('Open the Messages app')
  screenshot('setup-05-automation')

  // Ask now raises the Automation prompt through the part, with the step on screen.
  await click(r, 'go')
  await waitFor(
    () => inSetup<string[]>(r, `(s) => s.part.calls`),
    (c) => c.includes('check_automation'),
  )
  expect(await inSetup<string[]>(r, `(s) => s.part.calls`)).toEqual(['enable', 'check_automation'])

  await inSetup(r, `(s) => s.part.grant('automation_messages')`)
  const done = await until(r, 'Texts are on')
  expect(done).toContain('Go to your Grover chat')
  // one name (the retired product names are refused in every exported file by the leak check).
  expect(done).not.toMatch(/helper/i)
  screenshot('setup-06-texts-on')
})
