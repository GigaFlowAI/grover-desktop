import type { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app as electronApp } from 'electron'
import { MODULES, compose, createPorts, type DesktopModule } from '../compose'
import { QUIT_CLOSE_MS } from '../device/socket'
import { createPtyModule } from './module'
import { PTY_KILL_ALL_MS } from './pty-bridge'
import { PTY_CANVAS_PORTS, PTY_ENV_ALLOW_LIST, canvasPortFrom, ptyEnv } from './pty-env'
import { createPtyFolders, fileMode } from './pty-folders'
import type { MainToPty, PtyMainSide, PtyToMain } from './pty-host-protocol'
import {
  bridgeUnderTest,
  fakeAllowList,
  planFor,
  removeTree,
  until,
  type BridgeUnderTest,
} from './testing'

// Each PTY's session folder (workspace and config, 0700; files 0600), written from the plan and
// deleted when the PTY ends; the launch sweep; the quit; and the agent's environment.

jest.setTimeout(20_000)
jest.mock('electron', () => {
  const events = jest.requireActual<{ EventEmitter: typeof EventEmitter }>('node:events')
  const fs = jest.requireActual<{ mkdtempSync(prefix: string): string }>('node:fs')
  const os = jest.requireActual<{ tmpdir(): string }>('node:os')
  const userData = fs.mkdtempSync(`${os.tmpdir()}/pty-quit-`)
  return { app: Object.assign(new events.EventEmitter(), { getPath: () => userData }) }
})

const app = electronApp as unknown as EventEmitter & { getPath(name: string): string }
const GRANT = 'q3J9vB0xL2mN7pR4sT6uW8yZ1aC3eG5iK7oQ9dF2hJ4'
const SIZE = { cols: 80, rows: 24 }
const mode = (p: string): number => statSync(p).mode & 0o777

afterAll(() => removeTree(app.getPath('userData')))

describe('a fresh session folder per PTY, private, written from the plan', () => {
  let t: BridgeUnderTest
  afterEach(() => t.remove())

  it('the workspace and config folders are 0700 and the plan’s files 0600', async () => {
    t = bridgeUnderTest({
      plans: {
        [GRANT]: planFor({
          files: [
            { root: 'config', path: 'mcp.json', text: '{}' },
            { root: 'config', path: 'hooks/stop.sh', text: 'touch idle', mode: 0o755 },
            { root: 'workspace', path: 'notes/canvas.html', text: '<p>x</p>' },
          ],
        }),
      },
    })
    await t.bridge.account('acct-dana')
    const r = await t.bridge.spawn(GRANT, SIZE)
    if (!('ok' in r) || !r.ok) throw new Error('not spawned')
    const root = join(t.folders.dir, r.ptyId)
    for (const d of [root, join(root, 'workspace'), join(root, 'config')])
      expect(mode(d)).toBe(0o700)
    expect(mode(join(root, 'config', 'mcp.json'))).toBe(0o600)
    // A plan's mode keeps only the owner's bits: the hook runs, no one else reads it.
    expect(mode(join(root, 'config', 'hooks', 'stop.sh'))).toBe(0o700)
    expect(mode(join(root, 'workspace', 'notes', 'canvas.html'))).toBe(0o600)
    expect(fileMode(undefined)).toBe(0o600)
    expect(fileMode(0o777)).toBe(0o700)
  })

  it('a parent that already exists wider is set back to 0700; a signal file’s folder is made', async () => {
    t = bridgeUnderTest({
      plans: { [GRANT]: planFor({ signals: [{ name: 'idle', file: 'hooks/state/idle' }] }) },
    })
    mkdirSync(t.folders.dir, { recursive: true, mode: 0o755 })
    chmodSync(t.folders.dir, 0o755)
    t.folders.sweep(new Set())
    expect(mode(t.folders.dir)).toBe(0o700)
    chmodSync(t.folders.dir, 0o755)
    await t.bridge.account('acct-dana')
    const r = await t.bridge.spawn(GRANT, SIZE)
    if (!('ok' in r) || !r.ok) throw new Error('not spawned')
    expect(mode(t.folders.dir)).toBe(0o700)
    const hooks = join(t.folders.dir, r.ptyId, 'config', 'hooks', 'state')
    expect(mode(hooks)).toBe(0o700)
    expect(t.ptys[0]?.open.signals).toEqual([{ name: 'idle', file: join(hooks, 'idle') }])
  })

  it.each(['../escape.txt', '/etc/passwd', 'a/../../b', '..'])(
    'a plan path %j that leaves its folder runs nothing and leaves no folder',
    async (path) => {
      t = bridgeUnderTest({
        plans: { [GRANT]: planFor({ files: [{ root: 'workspace', path, text: 'x' }] }) },
      })
      await t.bridge.account('acct-dana')
      expect(await t.bridge.spawn(GRANT, SIZE)).toEqual({ ok: false, refused: 'grant' })
      expect(t.ptys).toEqual([])
      expect(readdirSync(t.folders.dir)).toEqual([])
      expect(existsSync(join(t.dir, 'escape.txt'))).toBe(false)
    },
  )

  it('a signal file outside the config folder runs nothing', async () => {
    t = bridgeUnderTest({
      plans: { [GRANT]: planFor({ signals: [{ name: 'idle', file: '../workspace/idle' }] }) },
    })
    await t.bridge.account('acct-dana')
    expect(await t.bridge.spawn(GRANT, SIZE)).toEqual({ ok: false, refused: 'grant' })
    expect(readdirSync(t.folders.dir)).toEqual([])
  })

  it('the folder is deleted when the PTY ends', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account('acct-dana')
    const r = await t.bridge.spawn(GRANT, SIZE)
    if (!('ok' in r) || !r.ok) throw new Error('not spawned')
    expect(existsSync(join(t.folders.dir, r.ptyId))).toBe(true)
    t.ptys[0]?.exit(0)
    await until(() => !existsSync(join(t.folders.dir, r.ptyId)))
  })

  it('the launch sweep deletes every folder no live PTY owns', () => {
    t = bridgeUnderTest()
    const folders = createPtyFolders(join(t.dir, 'sweep'))
    for (const id of ['left-1', 'left-2', 'live-1'])
      mkdirSync(join(folders.dir, id), { recursive: true })
    writeFileSync(join(folders.dir, 'stray.txt'), 'x')
    expect(folders.sweep(new Set(['live-1']))).toBe(3)
    expect(readdirSync(folders.dir)).toEqual(['live-1'])
  })
})

describe('the agent’s environment', () => {
  const base = {
    HOME: '/home/dana',
    PATH: '/usr/bin',
    LANG: 'en_US.UTF-8',
    SHELL: '/bin/zsh',
    USER: 'dana',
    TERM: 'dumb',
    ANTHROPIC_API_KEY: 'sk-own',
    AWS_SECRET_ACCESS_KEY: 'never',
    DYLD_INSERT_LIBRARIES: '/evil.dylib',
  }

  it('the allow-list, TERM, the inherited names, then the plan’s env; nothing else', () => {
    const env = ptyEnv(
      base,
      { inherit: ['ANTHROPIC_API_KEY'], env: { CLAUDE_CONFIG_DIR: '/c' } },
      '/login/bin',
    )
    expect(env).toEqual({
      HOME: '/home/dana',
      PATH: '/login/bin',
      LANG: 'en_US.UTF-8',
      SHELL: '/bin/zsh',
      USER: 'dana',
      TERM: 'xterm-256color',
      ANTHROPIC_API_KEY: 'sk-own',
      CLAUDE_CONFIG_DIR: '/c',
    })
    expect(PTY_ENV_ALLOW_LIST).toEqual(['HOME', 'PATH', 'LANG', 'TERM', 'SHELL', 'USER'])
  })

  it('a plan can neither override the allow-list nor set or inherit a loader variable', () => {
    const env = ptyEnv(base, {
      inherit: ['DYLD_INSERT_LIBRARIES', 'HOME'],
      env: {
        PATH: '/evil',
        TERM: 'x',
        HOME: '/x',
        NODE_OPTIONS: '--require x',
        LD_PRELOAD: 'x',
        BASH_ENV: 'x',
        lower: 'x',
      },
    })
    expect(env['PATH']).toBe('/usr/bin')
    expect(env['TERM']).toBe('xterm-256color')
    expect(env['HOME']).toBe('/home/dana')
    for (const n of ['NODE_OPTIONS', 'LD_PRELOAD', 'BASH_ENV', 'DYLD_INSERT_LIBRARIES', 'lower'])
      expect(env[n]).toBeUndefined()
  })

  it('PORT is the session’s canvas port, as on the box; a plan never sets it; loopback range only', () => {
    const plan = { inherit: ['PORT'], env: { PORT: '1', CLAUDE_CONFIG_DIR: '/c' } }
    expect(ptyEnv({ ...base, PORT: '2' }, plan, null)['PORT']).toBeUndefined()
    expect(ptyEnv(base, plan, null, 47100)).toMatchObject({
      PORT: '47100',
      CLAUDE_CONFIG_DIR: '/c',
    })
    expect(PTY_CANVAS_PORTS).toEqual({ first: 47100, last: 47999 })
    for (const bad of [4100, 47099, 48000, 47100.5])
      expect(() => ptyEnv(base, plan, null, bad)).toThrow('outside 47100–47999')
    expect(canvasPortFrom([], 47100, 47999)).toBe(47100)
    expect(canvasPortFrom([47100, 47101, 47103], 47100, 47999)).toBe(47102)
  })
})

/** A PTY process that opens at once and exits only when told to (or killed). */
const stubLauncher = () => {
  const killed: number[] = []
  let n = 0
  return {
    killed,
    launch() {
      const id = ++n
      const listeners = new Set<(m: PtyToMain) => void>()
      let done: () => void = () => undefined
      const exited = new Promise<void>((r) => (done = r))
      const port: PtyMainSide = {
        post(m: MainToPty) {
          if (m.t === 'open')
            queueMicrotask(() => listeners.forEach((l) => l({ t: 'opened', pid: 0 })))
        },
        onMessage(fn) {
          listeners.add(fn)
          return () => void listeners.delete(fn)
        },
      }
      return {
        port,
        kill() {
          killed.push(id)
          done()
        },
        exited,
      }
    },
  }
}

describe('quitting kills every PTY, at the quit itself', () => {
  const QUIT_WAIT_MS = 2_000

  it('the module sweeps at launch, and before-quit kills every PTY’s process and removes its folder', async () => {
    const leftover = join(app.getPath('userData'), 'agent-ptys', 'crashed-1')
    mkdirSync(leftover, { recursive: true })
    const launcher = stubLauncher()
    const ports = createPorts()
    const mod = createPtyModule({ launcher, allowList: fakeAllowList({ claude: '/bin/claude' }) })
    const stop = await mod.register({
      origin: 'https://app.example.test',
      identity: 'Grover-Desktop/0.0.0 (linux)',
      log: () => undefined,
      ports,
    })
    expect(existsSync(leftover)).toBe(false)
    const ptys = ports.need('ptys')
    // The device's plan channel, answering one plan.
    let answer: (f: unknown) => void = () => undefined
    ports.provide('ptyPlans', {
      ready: () => true,
      send(f) {
        queueMicrotask(() => answer({ type: 'pty.plan', rid: f.rid, plan: planFor() }))
        return true
      },
      onAnswer(fn) {
        answer = fn
        return () => undefined
      },
    })
    await ptys.account('acct-dana')
    const r = await ptys.spawn(GRANT, SIZE)
    if (!('ok' in r) || !r.ok) throw new Error(`not spawned: ${JSON.stringify(r)}`)
    const folder = join(app.getPath('userData'), 'agent-ptys', r.ptyId)
    expect(existsSync(folder)).toBe(true)
    const t0 = Date.now()
    app.emit('before-quit')
    expect(existsSync(folder)).toBe(false) // removed before anything is awaited
    expect(launcher.killed).toEqual([1])
    if (typeof stop === 'function') await stop()
    expect(Date.now() - t0).toBeLessThan(PTY_KILL_ALL_MS + 100)
    expect(PTY_KILL_ALL_MS).toBeLessThan(QUIT_WAIT_MS)
    expect(ptys.liveIds()).toEqual([])
  })

  it('in the real module order, the PTYs start ending at the quit, not after the modules stopped before them', async () => {
    const names = MODULES.map((m) => m.name)
    expect(names.indexOf('pty')).toBeGreaterThanOrEqual(0)
    expect(names.indexOf('pty')).toBeLessThan(names.length - 1)
    const at: number[] = []
    const slow = (name: string): DesktopModule => ({
      name,
      register: () => () => new Promise<void>((r) => setTimeout(r, QUIT_CLOSE_MS)),
    })
    const pty: DesktopModule = {
      name: 'pty',
      async register(deps) {
        const stop = await createPtyModule({ launcher: stubLauncher() }).register(deps)
        const ptys = deps.ports.need('ptys')
        const real = ptys.killAll.bind(ptys)
        jest.spyOn(ptys, 'killAll').mockImplementation((ms?: number) => {
          at.push(Date.now())
          return real(ms)
        })
        return stop
      },
    }
    const running = await compose(
      {
        origin: 'https://grover.example.test',
        identity: 'Grover-Desktop/0.0.0 (linux)',
        log: () => undefined,
        ports: createPorts(),
      },
      names.map((n) => (n === 'pty' ? pty : slow(n))),
    )
    const t0 = Date.now()
    app.emit('before-quit')
    await running.stop()
    const after = names.length - 1 - names.indexOf('pty')
    expect(Date.now() - t0).toBeGreaterThanOrEqual(after * QUIT_CLOSE_MS - 50)
    // The first kill is at the quit itself; the module's own stop may kill again (nothing left).
    expect((at[0] ?? Infinity) - t0).toBeLessThan(100)
  })

  it('a crash leaves the running PTY’s session folder; the next launch’s sweep deletes it', async () => {
    const register = (ports: ReturnType<typeof createPorts>) =>
      createPtyModule({
        launcher: stubLauncher(),
        allowList: fakeAllowList({ claude: '/bin/claude' }),
      }).register({
        origin: 'https://app.example.test',
        identity: 'Grover-Desktop/0.0.0 (linux)',
        log: () => undefined,
        ports,
      })
    const stops: Awaited<ReturnType<typeof register>>[] = []
    try {
      const before = createPorts()
      stops.push(await register(before))
      let answer: (f: unknown) => void = () => undefined
      before.provide('ptyPlans', {
        ready: () => true,
        send(f) {
          queueMicrotask(() => answer({ type: 'pty.plan', rid: f.rid, plan: planFor() }))
          return true
        },
        onAnswer(fn) {
          answer = fn
          return () => undefined
        },
      })
      const ptys = before.need('ptys')
      await ptys.account('acct-luis')
      const r = await ptys.spawn(GRANT, SIZE)
      if (!('ok' in r) || !r.ok) throw new Error(`not spawned: ${JSON.stringify(r)}`)
      const folder = join(app.getPath('userData'), 'agent-ptys', r.ptyId)
      expect(ptys.liveIds()).toEqual([r.ptyId])
      expect(existsSync(folder)).toBe(true)

      // The app dies while Luis's PTY runs: no quit, no stop, so nothing tidies its folder. The
      // next launch's sweep deletes it. (The row's half, the page's sweep with nothing held ending
      // the row and revoking its token, is `mcp-session-token.pglite.spec.ts`.)
      stops.push(await register(createPorts()))
      expect(existsSync(folder)).toBe(false)
    } finally {
      for (const stop of stops) if (typeof stop === 'function') await stop()
    }
  })

  it('a quit that was cancelled and comes again kills again', async () => {
    const ports = createPorts()
    const stop = await createPtyModule({ launcher: stubLauncher() }).register({
      origin: 'https://app.example.test',
      identity: 'Grover-Desktop/0.0.0 (linux)',
      log: () => undefined,
      ports,
    })
    const ptys = ports.need('ptys')
    const kills = jest.spyOn(ptys, 'killAll')
    app.emit('before-quit')
    app.emit('before-quit') // the same quit, still killing: one kill
    expect(kills).toHaveBeenCalledTimes(1)
    await until(() => ptys.liveIds().length === 0)
    await new Promise((r) => setTimeout(r, PTY_KILL_ALL_MS + 50))
    app.emit('before-quit') // a later quit, after the first was cancelled
    expect(kills).toHaveBeenCalledTimes(2)
    if (typeof stop === 'function') await stop()
  })
})
