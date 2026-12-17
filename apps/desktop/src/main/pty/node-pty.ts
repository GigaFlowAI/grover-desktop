import { chmodSync, existsSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { currentPlatform, nodePlatformName } from '../../platform'

// node-pty, as one PTY's own process uses it. node-pty is a native module: it is required here,
// lazily, and this file is reached only from that process's entry (`pty-entry.ts`, an Electron
// utilityProcess), never from the main process or a renderer. Its flow control is the bridge's
// backpressure: `pause` stops reading the PTY (the agent then blocks on a full PTY), `resume`
// reads again.

/** The few members of node-pty's IPty a PTY process uses (its own types are not needed to build). */
export interface IPty {
  readonly pid: number
  onData(listener: (data: Buffer | string) => void): { dispose(): void }
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): { dispose(): void }
  write(data: Buffer | string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
  pause(): void
  resume(): void
}

export interface NodePty {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string
      cols: number
      rows: number
      cwd: string
      env: Record<string, string>
      encoding: null
    },
  ): IPty
}

/** node-pty, loaded on first use. */
export function loadNodePty(): NodePty {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- a native module, loaded only in the PTY's process
  return require('node-pty') as NodePty
}

/**
 * node-pty 1.1.0's darwin prebuilds ship `spawn-helper` without its exec bit when no install
 * script ran (a packaged app, a copied tree), and every spawn then fails with "posix_spawnp
 * failed". Sets the bit once, before the first spawn (a known node-pty fix). Under the app's asar
 * the helper lives in `app.asar.unpacked`, as node-pty itself looks for it.
 */
export function ensureSpawnHelper(resolve: (id: string) => string = require.resolve): void {
  const platform = currentPlatform()
  if (platform === 'windows') return
  let lib: string
  try {
    lib = dirname(resolve('node-pty')).replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked')
  } catch {
    return
  }
  for (const dir of [`prebuilds/${nodePlatformName(platform)}-${process.arch}`, 'build/Release']) {
    const helper = join(lib, '..', dir, 'spawn-helper')
    if (!existsSync(helper)) continue
    const mode = statSync(helper).mode
    if ((mode & 0o111) !== 0o111) chmodSync(helper, mode | 0o755)
  }
}
