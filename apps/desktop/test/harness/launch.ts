import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { _electron, type ElectronApplication } from '@playwright/test'

// how an e2e spec starts Electron. Run it through
// `pnpm test:e2e` (the host lease, under `xvfb-run -a` on Linux), never bare `playwright`.

/** `--no-sandbox` only in a container, where Chromium's sandbox cannot start. */
export function needsNoSandbox(
  env: Readonly<Record<string, string | undefined>>,
  hasDockerEnv: boolean,
  uid: number | undefined,
): boolean {
  if (env['GROVER_DESKTOP_NO_SANDBOX'] === '1') return true
  if (env['GROVER_DESKTOP_NO_SANDBOX'] === '0') return false
  return hasDockerEnv || uid === 0
}

export interface LaunchOptions {
  /** The main-process file; default is the empty one beside this file. */
  readonly main?: string
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
}

export function launchArgs(o: LaunchOptions = {}): string[] {
  const noSandbox = needsNoSandbox(process.env, existsSync('/.dockerenv'), process.getuid?.())
  return [
    o.main ?? join(__dirname, 'empty-main.cjs'),
    ...(noSandbox ? ['--no-sandbox'] : []),
    ...(o.args ?? []),
  ]
}

export function launchApp(o: LaunchOptions = {}): Promise<ElectronApplication> {
  const env = Object.fromEntries(
    Object.entries({ ...process.env, ...o.env }).filter(
      (e): e is [string, string] => e[1] !== undefined,
    ),
  )
  return _electron.launch({ args: launchArgs(o), env, timeout: 30_000 })
}
