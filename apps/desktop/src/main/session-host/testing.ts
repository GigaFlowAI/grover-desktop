import { fork, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { build } from 'esbuild'
import type { HostLauncher, LaunchedHost } from './local-host'
import type { HostOpen, HostToMain, MainToHost } from './protocol'

// Tests only: LocalHost's host processes as Node children instead of Electron utilityProcesses.
// `bundleTestHost` bundles `test-entry.ts` (the host program over real node-pty, with the kit's
// levers) the way scripts/bundle.cjs bundles the app's entry, node-pty kept external; `forkLauncher`
// forks it once per session with Node's IPC (structured clone, as utilityProcess posts), and keeps
// what each session was opened with and everything the children wrote to stdio.

const DESKTOP = join(__dirname, '..', '..', '..')

/** Bundles the test host program into a fresh folder; returns the file and its folder's remover. */
export async function bundleTestHost(): Promise<{ file: string; remove: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), 'ags-test-host-'))
  const file = join(dir, 'session-host-test.js')
  await build({
    absWorkingDir: DESKTOP,
    entryPoints: [join(DESKTOP, 'src/main/session-host/test-entry.ts')],
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['node-pty'],
    conditions: ['source', 'module'],
    mainFields: ['main', 'module'],
    logLevel: 'silent',
  })
  return { file, remove: () => rmSync(dir, { recursive: true, force: true }) }
}

export interface ForkLauncher extends HostLauncher {
  /** What each session's host process was opened with, by session id. */
  readonly opens: Map<string, HostOpen>
  /** Each session's child, by session id. */
  readonly children: Map<string, ChildProcess>
  /** Everything every child wrote to stdout and stderr. */
  readonly output: string[]
  /** Kills every child still running. */
  killAll(): void
}

export function forkLauncher(file: string): ForkLauncher {
  const opens = new Map<string, HostOpen>()
  const children = new Map<string, ChildProcess>()
  const output: string[] = []
  return {
    opens,
    children,
    output,
    killAll() {
      for (const c of children.values()) if (c.exitCode === null && c.signalCode === null) c.kill()
    },
    launch(sessionId): LaunchedHost {
      const child = fork(file, [], {
        serialization: 'advanced',
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        // node-pty is resolved from the desktop's install, as from the app's node_modules.
        env: { ...process.env, NODE_PATH: join(DESKTOP, 'node_modules') },
      })
      children.set(sessionId, child)
      for (const s of [child.stdout, child.stderr])
        s?.on('data', (d: Buffer) => output.push(String(d)))
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
      return {
        port: {
          post(m: MainToHost) {
            if (m.call.op === 'open') opens.set(sessionId, m.call.open)
            if (child.connected) child.send(m)
          },
          onMessage(fn) {
            const l = (m: unknown): void => fn(m as HostToMain)
            child.on('message', l)
            return () => void child.off('message', l)
          },
        },
        kill: () => void child.kill(),
        exited,
      }
    },
  }
}

/** Every file under a folder, path (relative) → text; nothing when the folder is gone. */
export function filesUnder(dir: string): { path: string; text: string }[] {
  if (!existsSync(dir)) return []
  const out: { path: string; text: string }[] = []
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else out.push({ path: relative(dir, p), text: readFileSync(p, 'utf8') })
    }
  }
  walk(dir)
  return out
}

/** Waits for `what`, up to a limit. */
export const until = async (what: () => boolean, ms = 10_000): Promise<void> => {
  for (const end = Date.now() + ms; !what(); await new Promise((r) => setTimeout(r, 10)))
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms`)
}
