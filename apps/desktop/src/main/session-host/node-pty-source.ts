import { chmodSync, existsSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { TermSize } from '@grover/agent-session'
import type { PtyExit, PtyProcess, PtySource, PtySpawn } from '@grover/session-host'
import { currentPlatform, nodePlatformName } from '../../platform'
import { groupAlive, KILL_GRACE_MS, signalGroup } from './process-group'

// the host core's PtySource over node-pty, LocalHost's only PTY.
// node-pty is a native module: it is required here, lazily, and this file is reached only from the
// host process's entry (`host-entry.ts`, an Electron utilityProcess), never from the main process
// or a renderer (`local-host.rules.spec.ts` checks the imports). Its flow control is the core's
// backpressure: `pause` stops reading the PTY (the agent then blocks on a full PTY), `resume`
// reads again.

/** The few members of node-pty's IPty this source uses (its own types are not needed to build). */
interface IPty {
  readonly pid: number
  onData(listener: (data: Buffer | string) => void): { dispose(): void }
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): { dispose(): void }
  write(data: Buffer | string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
  pause(): void
  resume(): void
}

interface NodePty {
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
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- a native module, loaded only in the host process
  return require('node-pty') as NodePty
}

/**
 * node-pty 1.1.0's darwin prebuilds ship `spawn-helper` without its exec bit when no install
 * script ran (a packaged app, a copied tree), and every spawn then fails with "posix_spawnp
 * failed". Sets the bit once, before the first spawn (a known node-pty fix). Under the app's asar the
 * helper lives in `app.asar.unpacked`, as node-pty itself looks for it.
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

const bytesOf = (data: Buffer | string): Uint8Array =>
  typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)

/** A PtySource that spawns each agent in a node-pty PTY. */
export class NodePtySource implements PtySource {
  private helperChecked = false

  constructor(private readonly pty: () => NodePty = loadNodePty) {}

  spawn(spec: PtySpawn): Promise<AgentPty> {
    if (!this.helperChecked) {
      this.helperChecked = true
      try {
        ensureSpawnHelper()
      } catch {
        // A read-only or signed tree: the spawn below says whether the helper runs.
      }
    }
    const [file, ...args] = spec.argv
    if (!file) return Promise.reject(new Error('empty argv'))
    let proc: IPty
    try {
      proc = this.pty().spawn(file, args, {
        name: spec.env['TERM'] ?? 'xterm-256color',
        cols: spec.size.cols,
        rows: spec.size.rows,
        cwd: spec.cwd,
        // The whole env, as composed by the host: node-pty adds nothing to it.
        env: { ...spec.env },
        encoding: null,
      })
    } catch {
      // No session byte or path in the error: the caller only learns that it failed.
      return Promise.reject(new Error('the PTY could not start'))
    }
    return Promise.resolve(nodePtyProcess(proc))
  }
}

/** One node-pty PTY as the core reads it; output before the first subscriber is held for it. */
/** The agent's process id: it leads the PTY's process group. */
export type AgentPty = PtyProcess & { readonly pid: number }

export function nodePtyProcess(proc: IPty): AgentPty {
  const listeners = new Set<(bytes: Uint8Array) => void>()
  let held: Uint8Array[] | null = []
  const data = proc.onData((d) => {
    const bytes = bytesOf(d)
    if (held) held.push(bytes)
    else for (const l of listeners) l(bytes)
  })
  const exited = new Promise<PtyExit>((resolve) => {
    const sub = proc.onExit((e) => {
      sub.dispose()
      data.dispose()
      resolve({ how: 'exit', code: e.signal ? null : e.exitCode })
    })
  })
  let killed = false
  return {
    pid: proc.pid,
    onData(listener) {
      listeners.add(listener)
      if (held) {
        const was = held
        held = null
        for (const bytes of was) listener(bytes)
      }
      return () => listeners.delete(listener)
    },
    write: (bytes) => proc.write(Buffer.from(bytes)),
    resize: (size: TermSize) => proc.resize(size.cols, size.rows),
    exited,
    // The agent leads its PTY's process group: SIGTERM reaches everything it started (a
    // background job that ignores SIGHUP too), and SIGKILL follows if the group outlasts the grace.
    async kill() {
      if (killed) return
      killed = true
      signalGroup(proc.pid, 'SIGTERM')
      const late = await Promise.race([
        exited.then(() => false),
        new Promise<boolean>((r) => setTimeout(() => r(true), KILL_GRACE_MS).unref()),
      ])
      if (late || groupAlive(proc.pid)) signalGroup(proc.pid, 'SIGKILL')
    },
    pause: () => proc.pause(),
    resume: () => proc.resume(),
  }
}
