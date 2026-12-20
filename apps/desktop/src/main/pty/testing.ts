import { fork, type ChildProcess } from 'node:child_process'
import { chmodSync, lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import type { PtyPlan } from '@grover/device-protocol'
import type { PtySize } from '../../contracts/pty'
import type { PtyAllowList } from './pty-allow-list'
import { createPtyBridge, type PtyBridge, type PtyBridgeOptions } from './pty-bridge'
import { createPtyFolders, type PtyFolders } from './pty-folders'
import type { MainToPty, PtyOpen, PtyToMain } from './pty-host-protocol'
import type { Redeemed } from './pty-plan'
import type { PtyChild, PtyHandle, PtyLauncher } from './pty-process'

// Tests only: `pty@1`'s parts without Electron. `fakePty` is a PTY the spec drives by hand;
// `bridgeUnderTest` wires the bridge to fakes and a real folder in a temp dir; `bundlePtyTestHost`
// and `forkPtyLauncher` run the real PTY program over real node-pty in a Node child (Node's IPC in
// place of Electron's utilityProcess). Never bundled into the app.

const DESKTOP = join(__dirname, '..', '..', '..')

/** A PTY a spec drives: what it was opened with, what it was told, and levers for its output. */
export interface FakePty extends PtyHandle {
  readonly open: PtyOpen
  readonly written: Uint8Array[]
  readonly sizes: PtySize[]
  readonly flow: Array<'pause' | 'resume'>
  killed: number
  forced: boolean
  isPaused(): boolean
  print(bytes: Uint8Array | string): void
  touch(name: string): void
  exit(code: number | null): void
}

export function fakePty(open: PtyOpen, pid = 4242): FakePty {
  const dataFns = new Set<(b: Uint8Array) => void>()
  const signalFns = new Set<(n: string) => void>()
  let paused = false
  let done: (code: number | null) => void = () => undefined
  const exited = new Promise<number | null>((r) => (done = r))
  const p: FakePty = {
    open,
    pid,
    written: [],
    sizes: [],
    flow: [],
    killed: 0,
    forced: false,
    isPaused: () => paused,
    onData(fn) {
      dataFns.add(fn)
      return () => void dataFns.delete(fn)
    },
    onSignal(fn) {
      signalFns.add(fn)
      return () => void signalFns.delete(fn)
    },
    exited,
    write: (bytes) => void p.written.push(bytes),
    resize: (size) => void p.sizes.push(size),
    pause() {
      paused = true
      p.flow.push('pause')
    },
    resume() {
      paused = false
      p.flow.push('resume')
    },
    kill(force = false) {
      p.killed++
      if (force) p.forced = true
      done(null)
    },
    print(bytes) {
      const b = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes
      for (const fn of dataFns) fn(b)
    },
    touch(name) {
      for (const fn of signalFns) fn(name)
    },
    exit: (code) => done(code),
  }
  return p
}

/** A plan as the API builds it, with the placeholder folders. */
export function planFor(o: Partial<PtyPlan> = {}): PtyPlan {
  return {
    session: 'row-7d3e',
    binary: 'claude',
    argv: ['--mcp-config', '/__grover__/config/mcp.json'],
    env: { CLAUDE_CONFIG_DIR: '/__grover__/config', GROVER_SESSION_TOKEN: 'tok-91b' },
    inherit: ['ANTHROPIC_API_KEY'],
    files: [{ root: 'config', path: 'mcp.json', text: '{"dir":"/__grover__/workspace"}' }],
    signals: [{ name: 'idle', file: 'idle' }],
    ...o,
  }
}

/** An allow-list over a fixed table: name → path (null: not installed). */
export function fakeAllowList(
  installed: Readonly<Record<string, string | null>>,
  names: readonly string[] = ['claude'],
): PtyAllowList & { readonly probed: string[] } {
  const probed: string[] = []
  return {
    probed,
    allows: (n) => names.includes(n),
    resolve: (n) => Promise.resolve(names.includes(n) ? (installed[n] ?? null) : null),
    path: () => Promise.resolve('/login/bin:/usr/bin'),
    probe(n) {
      probed.push(n)
      return Promise.resolve(
        names.includes(n) && installed[n] ? { found: true, version: '2.0.14' } : { found: false },
      )
    },
  }
}

export interface BridgeUnderTest {
  readonly bridge: PtyBridge
  readonly folders: PtyFolders
  readonly dir: string
  /** Every PTY started, in order. */
  readonly ptys: FakePty[]
  /** Every grant redeemed, in order. */
  readonly grants: string[]
  remove(): void
}

/** The bridge over fakes: `plans` answers each grant (absent: refused), a real temp folder. */
export function bridgeUnderTest(
  o: {
    plans?: Readonly<Record<string, PtyPlan>>
    installed?: Readonly<Record<string, string | null>>
    env?: Readonly<Record<string, string>>
    options?: Partial<PtyBridgeOptions>
  } = {},
): BridgeUnderTest {
  const dir = mkdtempSync(join(tmpdir(), 'pty-bridge-'))
  const folders = createPtyFolders(join(dir, 'agent-ptys'))
  const ptys: FakePty[] = []
  const grants: string[] = []
  let n = 0
  const bridge = createPtyBridge({
    allowList: fakeAllowList(o.installed ?? { claude: '/login/bin/claude' }),
    redeem: (grant): Promise<Redeemed> => {
      grants.push(grant)
      const plan = o.plans?.[grant]
      return Promise.resolve(plan ? { ok: true, plan } : { ok: false })
    },
    folders,
    start: (open) => {
      const p = fakePty(open, 5000 + ptys.length)
      ptys.push(p)
      return Promise.resolve(p)
    },
    env: o.env ?? { HOME: '/home/dana', PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk-own' },
    uuid: () => `pty-${++n}`,
    ...o.options,
  })
  return {
    bridge,
    folders,
    dir,
    ptys,
    grants,
    remove: () => rmSync(dir, { recursive: true, force: true }),
  }
}

/** Bundles the test PTY program into a fresh folder; returns the file and its folder's remover. */
export async function bundlePtyTestHost(): Promise<{ file: string; remove: () => void }> {
  const dir = mkdtempSync(join(tmpdir(), 'pty-test-host-'))
  const file = join(dir, 'pty-host-test.js')
  await build({
    absWorkingDir: DESKTOP,
    entryPoints: [join(DESKTOP, 'src/main/pty/test-entry.ts')],
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['node-pty'],
    conditions: ['source', 'module'],
    logLevel: 'silent',
  })
  return { file, remove: () => rmSync(dir, { recursive: true, force: true }) }
}

/** PTY processes as Node children; keeps each child and everything they wrote to stdio. */
export function forkPtyLauncher(file: string): PtyLauncher & {
  readonly children: ChildProcess[]
  readonly output: string[]
  killAll(): void
} {
  const children: ChildProcess[] = []
  const output: string[] = []
  return {
    children,
    output,
    killAll() {
      for (const c of children) if (c.exitCode === null && c.signalCode === null) c.kill()
    },
    launch(): PtyChild {
      const child = fork(file, [], {
        serialization: 'advanced',
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        // node-pty is resolved from the desktop's install, as from the app's node_modules.
        env: { ...process.env, NODE_PATH: join(DESKTOP, 'node_modules') },
      })
      children.push(child)
      for (const s of [child.stdout, child.stderr])
        s?.on('data', (d: Buffer) => output.push(String(d)))
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
      return {
        port: {
          post(m: MainToPty) {
            if (child.connected) child.send(m)
          },
          onMessage(fn) {
            const l = (m: unknown): void => fn(m as PtyToMain)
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

/** Removes a temp folder that may hold read-only folders (the SDK's, 0555). */
export function removeTree(path: string): void {
  const open = (p: string): void => {
    const st = lstatSync(p, { throwIfNoEntry: false })
    if (!st?.isDirectory()) return
    chmodSync(p, 0o700)
    for (const n of readdirSync(p)) open(join(p, n))
  }
  open(path)
  rmSync(path, { recursive: true, force: true })
}

/** Waits for `what`, up to a limit. */
export const until = async (what: () => boolean, ms = 10_000): Promise<void> => {
  for (const end = Date.now() + ms; !what(); await new Promise((r) => setTimeout(r, 10)))
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms`)
}
