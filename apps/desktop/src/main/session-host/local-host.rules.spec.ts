import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import {
  adapterFallbacks,
  ADAPTERS,
  makeAdapterRegistry,
  type AgentAdapter,
  type TabDown,
} from '@grover/agent-session'
import {
  FAKE_AGENT,
  FAKE_STORE,
  sessionHostKit,
  type SessionHostHarness,
} from '@grover/agent-session/testing'
import type { PtyProcess, PtySource } from '@grover/session-host'
import { DEFAULT_ENTRIES, EXTERNAL } from '../../../scripts/bundle.cjs'
import { REPLAY_QUIET_MS, runHostProgram, watchIdleFile } from './host-program'
import { agentEnv } from './env'
import { LOCAL_LABEL, LocalHost, MAX_LOCAL_SESSIONS, STOP_ALL_MS } from './local-host'
import { nodePtyProcess } from './node-pty-source'
import { KILL_GRACE_MS } from './process-group'
import type { HostSide, HostToMain, MainToHost } from './protocol'
import { bundleTestHost, filesUnder, forkLauncher, until, type ForkLauncher } from './testing'

// LocalHost passes the SessionHost@1 kit with a shell
// as the agent, each session in its own host process over real node-pty; node-pty loads only in
// that process; the core's backpressure drives node-pty's pause and resume; a session outlives its
// tab and ends on stop, the agent's exit, its process going, or the app quitting.

jest.setTimeout(60_000)

const { mcp, toolLimit, instructions, firstTurn, idle, nudgeInput, ...bare } = FAKE_AGENT.descriptor
void [toolLimit, instructions, firstTurn, idle, nudgeInput]

/** The fake agent's descriptor and files, but the agent is a shell: `sh -c 'exec cat'`. */
const SHELL_AGENT: AgentAdapter = {
  descriptor: { ...FAKE_AGENT.descriptor, id: 'local-shell' },
  launch: (ctx) => ({ ...FAKE_AGENT.launch(ctx), argv: ['sh', '-c', 'exec cat'] }),
}
/** A shell that ends by itself. */
const EXITING_AGENT: AgentAdapter = {
  descriptor: { ...FAKE_AGENT.descriptor, id: 'local-exits' },
  launch: (ctx) => ({ ...FAKE_AGENT.launch(ctx), argv: ['sh', '-c', 'read line; exit 3'] }),
}
/** A shell whose background job ignores SIGHUP (it outlives a PTY's close), then waits. */
const TRAP_AGENT: AgentAdapter = {
  descriptor: { ...FAKE_AGENT.descriptor, id: 'local-trap' },
  launch: (ctx) => ({
    ...FAKE_AGENT.launch(ctx),
    argv: ['sh', '-c', `trap '' HUP; sleep 1000 & echo "bg=$!"; exec cat`],
  }),
}
/** As TRAP_AGENT, but the background job ignores SIGTERM too: only SIGKILL ends it. */
const STUBBORN_AGENT: AgentAdapter = {
  descriptor: { ...FAKE_AGENT.descriptor, id: 'local-stubborn' },
  launch: (ctx) => ({
    ...FAKE_AGENT.launch(ctx),
    argv: ['sh', '-c', `trap '' HUP TERM; sleep 1000 & echo "bg=$!"; exec cat`],
  }),
}
/** A shell that prints its whole environment, then waits. */
const ENV_AGENT: AgentAdapter = {
  descriptor: { ...FAKE_AGENT.descriptor, id: 'local-env' },
  launch: (ctx) => ({
    ...FAKE_AGENT.launch(ctx),
    argv: ['sh', '-c', 'env; echo env-done-5c; exec cat'],
  }),
}
const WEAK_AGENT: AgentAdapter = {
  ...FAKE_AGENT,
  descriptor: { ...bare, mcp, id: 'local-weak', credentials: [{ kind: 'own-login' }] },
}
const OFFLINE_AGENT: AgentAdapter = { ...FAKE_AGENT, descriptor: { ...bare, id: 'local-offline' } }

const adapters = makeAdapterRegistry([
  ...ADAPTERS,
  FAKE_AGENT,
  SHELL_AGENT,
  EXITING_AGENT,
  TRAP_AGENT,
  STUBBORN_AGENT,
  ENV_AGENT,
  WEAK_AGENT,
  OFFLINE_AGENT,
])

let bundle: { file: string; remove: () => void }
let launcher: ForkLauncher
const made: { host: LocalHost; dir: string; lines: string[] }[] = []

beforeAll(async () => {
  bundle = await bundleTestHost()
  launcher = forkLauncher(bundle.file)
})

afterAll(async () => {
  for (const m of made) await m.host.stopAll()
  launcher.killAll()
  for (const m of made) rmSync(m.dir, { recursive: true, force: true })
  bundle.remove()
})

/** The desktop env the hosts read (and a junk variable that must never reach the agent). */
const HOST_ENV = (dir: string) => ({
  HOME: dir,
  PATH: process.env['PATH'],
  LANG: 'C.UTF-8',
  SHELL: '/bin/sh',
  USER: 'agent',
  DESKTOP_SECRET_3e: 'never-in-the-agent',
})

const lines = new WeakMap<LocalHost, string[]>()
const dirs = new WeakMap<LocalHost, string>()

function makeHost(o: { onEnded?: (id: string) => void } = {}): LocalHost {
  const dir = mkdtempSync(join(tmpdir(), 'ags-local-'))
  const logged: string[] = []
  const host = new LocalHost({
    adapters,
    store: FAKE_STORE,
    launcher,
    dir,
    env: HOST_ENV(dir),
    log: (event, fields) => logged.push(`${event} ${JSON.stringify(fields ?? {})}`),
    ...(o.onEnded ? { onEnded: o.onEnded } : {}),
  })
  lines.set(host, logged)
  dirs.set(host, dir)
  made.push({ host, dir, lines: logged })
  return host
}

const harness: SessionHostHarness<LocalHost> = {
  make: () => makeHost(),
  adapters,
  agent: SHELL_AGENT.descriptor.id,
  weakAgent: WEAK_AGENT.descriptor.id,
  ineligibleAgent: OFFLINE_AGENT.descriptor.id,
  idle: async (host, id) => void (await host.lever(id, { lever: 'idle' })),
  nudgesSeen: async (host, id) => {
    const written = (await host.lever(id, { lever: 'written' })) ?? ''
    return [...written.matchAll(/\[nudge (\d+) (\d+)\]/g)].map((m) => ({
      messages: Number(m[1]),
      clicks: Number(m[2]),
    }))
  },
  advance: async (host, ms) => {
    for (const id of host.liveIds()) await host.lever(id, { lever: 'advance', ms })
  },
  logs: (host) => [...(lines.get(host) ?? []), ...launcher.output],
  holdsWorkspace: (host, id) => Promise.resolve(host.holdsFolder(id)),
  spawned: (host, id) => {
    const open = launcher.opens.get(id)
    if (!open) throw new Error('not opened')
    const folder = join(dirs.get(host) ?? '', id)
    const files = ['config', 'workspace'].flatMap((root) =>
      filesUnder(join(folder, root)).map((f) => ({ path: `${root}/${f.path}`, text: f.text })),
    )
    return Promise.resolve({ argv: open.spawn.argv, env: open.spawn.env, files })
  },
}

sessionHostKit('LocalHost (a shell, each session in its own host process)', harness)

const enc = new TextEncoder()
const dec = new TextDecoder()
const spec = (agent: string = SHELL_AGENT.descriptor.id) => ({
  agent,
  chat: { id: 'chat-local', name: 'Local chat' },
  seed: {
    chatId: 'chat-local',
    version: 1,
    files: [{ path: 'canvas.html', bytes: enc.encode('<p>v1</p>') }],
  },
  size: { cols: 80, rows: 24 },
  mcpUrl: 'https://grover.example.test/api/v1/mcp',
  prompts: { instructions: 'i', firstTurn: 'f' },
})
const screenOf = (frames: TabDown[]): string =>
  frames.map((f) => (f.kind === 'bytes' ? dec.decode(f.bytes) : '')).join('')

describe('one host process per session, node-pty only there', () => {
  it('each session runs in a process of its own; stopping one leaves the other running', async () => {
    const host = makeHost()
    const a = await host.start(spec())
    const b = await host.start(spec())
    const pa = launcher.children.get(a.sessionId)
    const pb = launcher.children.get(b.sessionId)
    expect(pa?.pid).toBeDefined()
    expect(pb?.pid).toBeDefined()
    expect(pa?.pid).not.toBe(pb?.pid)
    expect(pa?.pid).not.toBe(process.pid)
    await host.stop(a.sessionId)
    await until(() => pa?.exitCode !== null || pa?.signalCode !== null)
    expect(pb?.exitCode).toBeNull()
    expect(host.liveIds()).toEqual([b.sessionId])
    const frames: TabDown[] = []
    const t = await host.attach(b.sessionId, 'input', (f) => frames.push(f))
    await host.write(b.sessionId, t.id, enc.encode('still-here-4a1\r'))
    await until(() => screenOf(frames).includes('still-here-4a1'))
    await host.stop(b.sessionId)
  })

  it('the host frame says local, on your Mac, input never from the relay', async () => {
    const host = makeHost()
    const { sessionId, host: info } = await host.start(spec())
    expect(info).toMatchObject({ kind: 'local', label: LOCAL_LABEL, remoteInput: false })
    await host.stop(sessionId)
  })

  it('an agent missing a capability starts with its degrade chips; an ineligible one never starts', async () => {
    const host = makeHost()
    const weak = await host.start(spec(WEAK_AGENT.descriptor.id))
    const chips = adapterFallbacks(WEAK_AGENT.descriptor).flatMap((f) =>
      f.surface === 'tab' && f.chip ? [{ key: f.fallback, text: f.chip }] : [],
    )
    expect(chips.length).toBeGreaterThan(0)
    expect(weak.host.notices).toEqual(chips)
    await host.stop(weak.sessionId)
    const before = launcher.children.size
    await expect(host.start(spec(OFFLINE_AGENT.descriptor.id))).rejects.toMatchObject({
      code: 'not-eligible',
    })
    expect(launcher.children.size).toBe(before)
  })

  it('only node-pty-source.ts requires node-pty, and only the host process entries reach it', () => {
    const SRC = resolve(__dirname, '..', '..')
    const all = (d: string): string[] =>
      readdirSync(d).flatMap((n) => {
        const p = join(d, n)
        return statSync(p).isDirectory()
          ? all(p)
          : /\.tsx?$/.test(n) && !/\.spec\.ts$/.test(n)
            ? [p]
            : []
      })
    const files = all(SRC)
    const requiresPty = files.filter((f) =>
      /require\(['"]node-pty['"]\)|from ['"]node-pty['"]/.test(readFileSync(f, 'utf8')),
    )
    expect(requiresPty.map((f) => relative(SRC, f))).toEqual([
      'main/session-host/node-pty-source.ts',
    ])
    // The relative imports each entry reaches.
    const reach = (entry: string): Set<string> => {
      const seen = new Set<string>()
      const visit = (f: string): void => {
        if (seen.has(f)) return
        seen.add(f)
        const text = readFileSync(f, 'utf8')
        for (const m of text.matchAll(
          /(?:^|\n)\s*(?:import|export)\b(?!\s+type\b)[^'"]*?from\s+['"](\.{1,2}\/[^'"]+)['"]/g,
        )) {
          const base = resolve(dirname(f), m[1] ?? '')
          const hit = [`${base}.ts`, join(base, 'index.ts')].find((p) => files.includes(p))
          if (hit) visit(hit)
        }
      }
      visit(entry)
      return seen
    }
    const pty = join(SRC, 'main/session-host/node-pty-source.ts')
    for (const e of ['main/index.ts', 'preload/index.ts', 'preload/canvas.ts'])
      expect({ e, pty: reach(join(SRC, e)).has(pty) }).toEqual({ e, pty: false })
    expect(reach(join(SRC, 'main/session-host/host-entry.ts')).has(pty)).toBe(true)
    // The bundle: the host entry is its own file, and node-pty is never bundled into any.
    expect(DEFAULT_ENTRIES['session-host']).toBe('src/main/session-host/host-entry.ts')
    expect(EXTERNAL).toContain('node-pty')
  })
})

describe('a session outlives its tab, and ends on stop, the agent’s exit, its process going or quit', () => {
  it('closing the tab (a detach) leaves the session running; a new tab picks it up', async () => {
    const host = makeHost()
    const { sessionId } = await host.start(spec())
    const first: TabDown[] = []
    const a = await host.attach(sessionId, 'input', (f) => first.push(f))
    await host.write(sessionId, a.id, enc.encode('before-close-7d2\r'))
    await until(() => screenOf(first).includes('before-close-7d2'))
    a.detach()
    expect(host.liveIds()).toContain(sessionId)
    const second: TabDown[] = []
    const b = await host.attach(sessionId, 'input', (f) => second.push(f))
    // The new tab gets the screen, with what was typed before the first tab closed.
    await until(() => screenOf(second).includes('before-close-7d2'))
    await host.write(sessionId, b.id, enc.encode('after-close-0c5\r'))
    await until(() => screenOf(second).includes('after-close-0c5'))
    expect(screenOf(first)).not.toContain('after-close-0c5')
    await host.stop(sessionId)
  })

  it('the agent exiting ends the session: exit frame, folder gone, calls refused', async () => {
    const ended: string[] = []
    const host = makeHost({ onEnded: (id) => ended.push(id) })
    const { sessionId } = await host.start(spec(EXITING_AGENT.descriptor.id))
    const frames: TabDown[] = []
    const a = await host.attach(sessionId, 'input', (f) => frames.push(f))
    await host.write(sessionId, a.id, enc.encode('go\r'))
    await until(() => ended.includes(sessionId))
    expect(frames.at(-1)).toEqual({ kind: 'text', frame: { type: 'exit', code: 3 } })
    expect(host.holdsFolder(sessionId)).toBe(false)
    expect(host.liveIds()).toEqual([])
    await expect(host.write(sessionId, a.id, enc.encode('x'))).rejects.toMatchObject({
      code: 'ended',
    })
  })

  it('its host process going (a crash) ends the session and tells its tabs', async () => {
    const ended: string[] = []
    const host = makeHost({ onEnded: (id) => ended.push(id) })
    const { sessionId } = await host.start(spec())
    const frames: TabDown[] = []
    await host.attach(sessionId, 'input', (f) => frames.push(f))
    launcher.children.get(sessionId)?.kill('SIGKILL')
    await until(() => ended.includes(sessionId))
    expect(frames.at(-1)).toEqual({ kind: 'text', frame: { type: 'exit', code: null } })
    expect(host.holdsFolder(sessionId)).toBe(false)
  })

  it('the app quitting (stopAll) ends every session and its process', async () => {
    const host = makeHost()
    const ids = [(await host.start(spec())).sessionId, (await host.start(spec())).sessionId]
    await host.stopAll()
    expect(host.liveIds()).toEqual([])
    for (const id of ids) {
      const child = launcher.children.get(id)
      await until(() => child?.exitCode !== null || child?.signalCode !== null)
      expect(host.holdsFolder(id)).toBe(false)
    }
  })

  it('a start that fails leaves no process and no folder', async () => {
    const host = makeHost()
    const dir = dirs.get(host) ?? ''
    const before = launcher.children.size
    const own = new LocalHost({
      adapters,
      store: FAKE_STORE,
      launcher,
      dir,
      token: () => Promise.reject(new Error('no token')),
    })
    await expect(own.start(spec())).rejects.toThrow('the session could not start')
    expect(own.liveIds()).toEqual([])
    expect(launcher.children.size).toBe(before)
    expect(readdirSync(dir)).toEqual([])
  })
})

// The host program in this process, over a PTY the spec drives.
function programOver(proc: PtyProcess, o: { watch?: (fire: () => void) => void } = {}) {
  const toHost = new Set<(m: MainToHost) => void>()
  const heard: HostToMain[] = []
  const port: HostSide = {
    post: (m) => void heard.push(m),
    onMessage(fn) {
      toHost.add(fn)
      return () => toHost.delete(fn)
    },
  }
  const source: PtySource = { spawn: () => Promise.resolve(proc) }
  runHostProgram({
    port,
    source,
    formatNudge: (c) => `[nudge ${c.messages} ${c.clicks}]`,
    ...(o.watch
      ? { watchIdle: (_file: string, fired: () => void) => (o.watch?.(fired), () => undefined) }
      : {}),
  })
  let rid = 0
  const call = async (c: MainToHost['call']): Promise<unknown> => {
    const id = ++rid
    for (const fn of toHost) fn({ t: 'call', rid: id, call: c })
    await until(() => heard.some((m) => m.t === 'reply' && m.rid === id))
    const r = heard.find((m) => m.t === 'reply' && m.rid === id)
    if (r?.t === 'reply' && !r.ok) throw new Error(r.code)
    return r?.t === 'reply' && r.ok ? r.value : null
  }
  return { call, heard }
}

/** A PTY whose output the spec pushes; it records pause, resume and what was written. */
function drivenPty() {
  const listeners = new Set<(b: Uint8Array) => void>()
  const flow: string[] = []
  const written: string[] = []
  let exit: (e: { how: 'exit'; code: number }) => void = () => undefined
  const proc: PtyProcess = {
    onData: (l) => (listeners.add(l), () => void listeners.delete(l)),
    write: (b) => void written.push(dec.decode(b)),
    resize: () => undefined,
    exited: new Promise((r) => (exit = r)),
    kill: () => (exit({ how: 'exit', code: 0 }), Promise.resolve()),
    pause: () => void flow.push('pause'),
    resume: () => void flow.push('resume'),
  }
  return { proc, flow, written, emit: (b: Uint8Array) => listeners.forEach((l) => l(b)) }
}

const OPEN = {
  spawn: { argv: ['sh'], env: {}, cwd: '/', size: { cols: 80, rows: 24 } },
  info: { kind: 'local' as const, label: LOCAL_LABEL, remoteInput: false, notices: [] },
  idle: { signal: 'hook' as const, quietMs: 5_000 },
  nudgeInput: 'bracketed-paste' as const,
  idleFile: '/no/such/folder/idle',
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('nothing of a session is left once it ends', () => {
  it('stop ends the agent’s whole process group: a background job that ignores SIGHUP too', async () => {
    const host = makeHost()
    const { sessionId } = await host.start(spec(TRAP_AGENT.descriptor.id))
    const frames: TabDown[] = []
    await host.attach(sessionId, 'input', (f) => frames.push(f))
    await until(() => /bg=\d+/.test(screenOf(frames)))
    const pid = Number(/bg=(\d+)/.exec(screenOf(frames))?.[1])
    expect(alive(pid)).toBe(true)
    await host.stop(sessionId)
    await until(() => !alive(pid), 5_000)
  })

  it('after a host crash the agent’s group gets SIGTERM, then SIGKILL once the grace is over', async () => {
    const ended: string[] = []
    const host = makeHost({ onEnded: (id) => ended.push(id) })
    const { sessionId } = await host.start(spec(STUBBORN_AGENT.descriptor.id))
    const frames: TabDown[] = []
    await host.attach(sessionId, 'input', (f) => frames.push(f))
    await until(() => /bg=\d+/.test(screenOf(frames)))
    const pid = Number(/bg=(\d+)/.exec(screenOf(frames))?.[1])
    launcher.children.get(sessionId)?.kill('SIGKILL')
    await until(() => ended.includes(sessionId))
    const t0 = Date.now()
    // SIGTERM (and the PTY's SIGHUP) are ignored: it is still there until the grace runs out.
    await new Promise((r) => setTimeout(r, KILL_GRACE_MS / 2))
    expect(alive(pid)).toBe(true)
    await until(() => !alive(pid), KILL_GRACE_MS + 3_000)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(KILL_GRACE_MS / 2)
  })

  it('quitting (stopAll) ends every session, its processes and its folder within the quit wait', async () => {
    const host = makeHost()
    const started = [
      await host.start(spec(TRAP_AGENT.descriptor.id)),
      await host.start(spec(TRAP_AGENT.descriptor.id)),
    ]
    const pids: number[] = []
    for (const { sessionId } of started) {
      const frames: TabDown[] = []
      await host.attach(sessionId, 'input', (f) => frames.push(f))
      await until(() => /bg=\d+/.test(screenOf(frames)))
      pids.push(Number(/bg=(\d+)/.exec(screenOf(frames))?.[1]))
    }
    const t0 = Date.now()
    await host.stopAll()
    expect(Date.now() - t0).toBeLessThanOrEqual(STOP_ALL_MS + 250)
    expect(STOP_ALL_MS).toBeLessThan(2_000) // shell/boot.ts QUIT_WAIT_MS
    for (const { sessionId } of started) expect(host.holdsFolder(sessionId)).toBe(false)
    await until(() => pids.every((pid) => !alive(pid)), 5_000)
  })

  it('at most four sessions run at once; one more is refused busy until one ends', async () => {
    const host = makeHost()
    expect(MAX_LOCAL_SESSIONS).toBe(4)
    const ids: string[] = []
    for (let i = 0; i < MAX_LOCAL_SESSIONS; i++) ids.push((await host.start(spec())).sessionId)
    await expect(host.start(spec())).rejects.toMatchObject({ code: 'busy' })
    await host.stop(ids[0] ?? '')
    ids.push((await host.start(spec())).sessionId)
    await host.stopAll()
  })
})

describe('the agent’s whole environment, as its shell sees it', () => {
  it('`env` in the agent shell is agentEnv exactly (plus what sh itself sets)', async () => {
    const host = makeHost()
    // Wide enough that no line of `env` wraps on the screen.
    const { sessionId } = await host.start({
      ...spec(ENV_AGENT.descriptor.id),
      size: { cols: 500, rows: 50 },
    })
    const frames: TabDown[] = []
    await host.attach(sessionId, 'input', (f) => frames.push(f))
    await until(() => screenOf(frames).includes('env-done-5c'))
    const printed = Object.fromEntries(
      screenOf(frames)
        .split(/\r?\n/)
        .map((l) => /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(l.trim()))
        .flatMap((m) => (m ? [[m[1] ?? '', m[2] ?? '']] : [])),
    )
    // sh adds its own: the working folder, the shell level, the last command and the old folder.
    for (const own of ['PWD', 'OLDPWD', 'SHLVL', '_']) delete printed[own]
    const open = launcher.opens.get(sessionId)
    const token = open?.spawn.env['GROVER_SESSION_TOKEN'] ?? ''
    const configDir = join(dirs.get(host) ?? '', sessionId, 'config')
    const expected = agentEnv(
      ENV_AGENT.descriptor,
      { argv: [], env: { FAKE_AGENT_HOME: configDir }, files: [], typeAfterStart: [] },
      HOST_ENV(dirs.get(host) ?? ''),
      token,
    )
    expect(printed).toEqual(expected)
    await host.stop(sessionId)
  })
})

describe('node-pty’s flow control is the core’s backpressure', () => {
  it('output far past the parser pauses the PTY, and it resumes once parsed', async () => {
    const pty = drivenPty()
    const p = programOver(pty.proc)
    await p.call({ op: 'open', open: OPEN })
    const line = enc.encode(`${'y'.repeat(1023)}\n`)
    const mb = new Uint8Array(line.length * 1024)
    for (let i = 0; i < 1024; i++) mb.set(line, i * line.length)
    for (let i = 0; i < 9; i++) pty.emit(mb) // 9 MB at once: past the 8 MB watermark
    expect(pty.flow).toEqual(['pause'])
    await until(() => pty.flow.length === 2, 30_000)
    expect(pty.flow).toEqual(['pause', 'resume'])
    await p.call({ op: 'stop' })
  })

  it('node-pty’s own pause and resume are what the source hands the core; output before a subscriber is kept', () => {
    const calls: string[] = []
    let data: (d: Buffer) => void = () => undefined
    const proc = nodePtyProcess({
      pid: 1,
      onData: (l) => ((data = l), { dispose: () => undefined }),
      onExit: () => ({ dispose: () => undefined }),
      write: () => undefined,
      resize: () => undefined,
      kill: () => undefined,
      pause: () => void calls.push('pause'),
      resume: () => void calls.push('resume'),
    })
    data(Buffer.from('early-1'))
    const got: string[] = []
    proc.onData((b) => got.push(dec.decode(b)))
    data(Buffer.from('late-2'))
    expect(got).toEqual(['early-1', 'late-2'])
    proc.pause?.()
    proc.resume?.()
    expect(calls).toEqual(['pause', 'resume'])
  })

  it('a replay waits for the PTY to go quiet, so output already in flight is in it', async () => {
    const pty = drivenPty()
    const p = programOver(pty.proc)
    await p.call({ op: 'open', open: OPEN })
    pty.emit(enc.encode('first '))
    setTimeout(() => pty.emit(enc.encode('in-flight-2b8')), REPLAY_QUIET_MS / 2)
    const replay = (await p.call({ op: 'replay' })) as { serialized: string }
    expect(replay.serialized).toContain('in-flight-2b8')
    await p.call({ op: 'stop' })
  })
})

describe('the adapter’s idle hook reaches the core’s idle gate', () => {
  it('the idle file firing types the pending nudge (no lever, no quiet timer)', async () => {
    const pty = drivenPty()
    let fire: () => void = () => undefined
    const p = programOver(pty.proc, { watch: (f) => (fire = f) })
    await p.call({ op: 'open', open: OPEN })
    await p.call({ op: 'nudge', change: { messages: 2, clicks: 0 } })
    expect(pty.written.join('')).not.toContain('[nudge')
    fire()
    expect(pty.written.join('')).toContain('[nudge 2 0]')
    await p.call({ op: 'stop' })
  })

  it('the default watch hears the hook create or truncate the idle file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ags-idle-'))
    const file = join(dir, 'idle')
    let fired = 0
    const stop = watchIdleFile(file, () => fired++)
    try {
      writeFileSync(file, '') // what the hook does: `: > idle`
      await until(() => fired > 0)
      writeFileSync(join(dir, 'other'), '')
      const before = fired
      await new Promise((r) => setTimeout(r, 100))
      expect(fired).toBe(before)
    } finally {
      stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('without P3 a nudge is accepted and never typed', async () => {
    const pty = drivenPty()
    const toHost = new Set<(m: MainToHost) => void>()
    const heard: HostToMain[] = []
    runHostProgram({
      port: {
        post: (m) => void heard.push(m),
        onMessage: (fn) => (toHost.add(fn), () => undefined),
      },
      source: { spawn: () => Promise.resolve(pty.proc) },
    })
    const send = (rid: number, call: MainToHost['call']) =>
      toHost.forEach((fn) => fn({ t: 'call', rid, call }))
    send(1, { op: 'open', open: OPEN })
    send(2, { op: 'nudge', change: { messages: 1, clicks: 0 } })
    send(3, { op: 'lever', lever: 'idle' })
    await until(() => heard.filter((m) => m.t === 'reply').length === 3)
    expect(
      heard.filter((m) => m.t === 'reply').map((m) => (m.t === 'reply' ? m.ok : null)),
    ).toEqual([
      true,
      true,
      false, // a production program has no levers
    ])
    expect(pty.written).toEqual([])
  })
})
