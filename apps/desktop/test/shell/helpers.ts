import { build } from 'esbuild'
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ElectronApplication } from '@playwright/test'
import { startFixtures, type Fixtures } from '../fixtures/server'
import { launchApp, launchArgs } from '../harness/launch'

// bundles the shell once, starts the fixtures, launches the real shell.

const root = join(__dirname, '..', '..')
export const SHOTS =
  process.env['GROVER_SHOT_DIR'] ?? join(root, 'test-results', 'shell-screenshots')

export async function bundleShell(
  name = 'shell-test-main',
  entry = 'test/shell/shell-test-main.ts',
): Promise<string> {
  await build({
    absWorkingDir: root,
    entryPoints: {
      [name]: entry,
      preload: 'src/preload/index.ts',
      'canvas-preload': 'src/preload/canvas.ts',
    },
    outdir: 'dist',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
    logLevel: 'error',
  })
  return join(root, 'dist', `${name}.js`)
}

export interface Running {
  readonly app: ElectronApplication
  readonly userData: string
  readonly mainJs: string
  readonly env: Record<string, string>
  /** Runs `code` in the main view and returns its JSON-able result. */
  inMain<T = unknown>(code: string): Promise<T>
  mainUrl(): Promise<string>
  close(): Promise<void>
}

export async function startShell(
  mainJs: string,
  env: Record<string, string>,
  fixtures?: Fixtures,
  /** The app's data folder to open with, kept after the app closes; else a new one, deleted. */
  kept?: string,
): Promise<Running> {
  const userData = kept ?? mkdtempSync(join(tmpdir(), 'grover-desktop-e2e-'))
  const full = { GROVER_DESKTOP_ORIGIN: fixtures?.grover ?? '', ...env }
  const app = await launchApp({ main: mainJs, args: [`--user-data-dir=${userData}`], env: full })
  const inMain = <T>(code: string): Promise<T> =>
    app.evaluate(
      (_e, c) =>
        (
          globalThis as unknown as { __shell: { handle: { view: Electron.WebContentsView } } }
        ).__shell.handle.view.webContents.executeJavaScript(`(async () => (${c}))()`, true),
      code,
    ) as Promise<T>
  return {
    app,
    userData,
    mainJs,
    env: full,
    inMain,
    mainUrl: () =>
      app.evaluate(
        () =>
          (
            globalThis as unknown as { __shell?: { handle: { view: Electron.WebContentsView } } }
          ).__shell?.handle.view.webContents.getURL() ?? '',
      ),
    async close() {
      await app.close().catch(() => undefined)
      if (!kept) rmSync(userData, { recursive: true, force: true })
    },
  }
}

export const waitFor = async <T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  ms = 15_000,
): Promise<T> => {
  const end = Date.now() + ms
  let last = await fn()
  while (!ok(last) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 100))
    last = await fn()
  }
  return last
}

/** A second launch of the same app (same user data): it hands over its link and exits. */
export function secondLaunch(r: Running, link: string): Promise<number | null> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- in plain Node, `electron` is the path of the binary
  const electronPath = require('electron') as unknown as string
  const args = [...launchArgs({ main: r.mainJs, args: [`--user-data-dir=${r.userData}`] }), link]
  return new Promise((resolve) => {
    const child = spawn(electronPath, args, { env: { ...process.env, ...r.env }, stdio: 'ignore' })
    child.on('exit', (code) => resolve(code))
  })
}

/** The whole X screen as a PNG (xvfb): a real view is not part of any page's screenshot. */
export function screenshot(name: string): string {
  mkdirSync(SHOTS, { recursive: true })
  const file = join(SHOTS, `${name}.png`)
  execFileSync('import', ['-window', 'root', '-crop', '1100x760+0+0', '+repage', file], {
    env: process.env,
  })
  return file
}

export async function freePort(): Promise<number> {
  const s: Server = createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  const port = (s.address() as { port: number }).port
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

export { startFixtures }
