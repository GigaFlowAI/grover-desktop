import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { makeAdapterRegistry } from '@grover/agent-session'
import { FAKE_AGENT, FAKE_STORE } from '@grover/agent-session/testing'
import { electronLauncher, hostProcessEnv } from './electron-launcher'
import { LocalHost } from './local-host'
import { clearSessionFolders } from './module'
import type { MainToHost } from './protocol'

// the Electron side of a session's host process, over
// a fake `utilityProcess`: what is posted before the process has spawned waits for it, the process
// gets HOME and PATH only, and the process going ends its session. At launch, the folders a crash
// left are removed.

class FakeChild extends EventEmitter {
  readonly posted: MainToHost[] = []
  killed = false
  /** Answers every call as a host program would, once spawned. */
  auto = false
  constructor(
    readonly entry: string,
    readonly options: { env?: Record<string, string>; stdio?: string },
  ) {
    super()
  }
  postMessage(m: MainToHost): void {
    this.posted.push(m)
    if (this.auto)
      queueMicrotask(() =>
        this.emit('message', {
          t: 'reply',
          rid: m.rid,
          ok: true,
          value: m.call.op === 'open' ? { pid: null } : null,
        }),
      )
  }
  kill(): boolean {
    this.killed = true
    this.emit('exit', 0)
    return true
  }
}

const forks: FakeChild[] = []
jest.mock('electron', () => ({
  utilityProcess: {
    fork: (entry: string, _args: string[], options: FakeChild['options']) => {
      const child = new FakeChild(entry, options)
      forks.push(child)
      return child
    },
  },
  app: { getPath: () => '/nowhere' },
}))

const call = (rid: number): MainToHost => ({ t: 'call', rid, call: { op: 'share' } })

describe('one utilityProcess per session', () => {
  it('a message posted before the process spawned waits, then goes in order', () => {
    const launched = electronLauncher('/app/dist/session-host.js').launch('s1')
    const child = forks.at(-1)
    launched.port.post(call(1))
    launched.port.post(call(2))
    expect(child?.posted).toEqual([])
    child?.emit('spawn')
    launched.port.post(call(3))
    expect(child?.posted.map((m) => m.rid)).toEqual([1, 2, 3])
    expect(child?.entry).toBe('/app/dist/session-host.js')
    expect(child?.options.stdio).toBe('ignore')
  })

  it('the host process gets HOME and PATH of main’s env, nothing else', () => {
    electronLauncher('/x.js').launch('s2')
    expect(Object.keys(forks.at(-1)?.options.env ?? {}).sort()).toEqual(
      Object.keys(hostProcessEnv(process.env)).sort(),
    )
    expect(
      hostProcessEnv({ HOME: '/h', PATH: '/p', AWS_SECRET_ACCESS_KEY: 'x', NODE_OPTIONS: 'y' }),
    ).toEqual({ HOME: '/h', PATH: '/p' })
  })

  it('the process exiting ends its session: its folder goes and onEnded hears it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ags-electron-'))
    const ended: string[] = []
    try {
      const host = new LocalHost({
        adapters: makeAdapterRegistry([FAKE_AGENT]),
        store: FAKE_STORE,
        launcher: {
          launch: (id) => {
            const l = electronLauncher('/x.js').launch(id)
            const child = forks.at(-1)
            if (child) {
              child.auto = true
              child.emit('spawn')
            }
            return l
          },
        },
        dir,
        onEnded: (id) => ended.push(id),
      })
      const { sessionId } = await host.start({
        agent: FAKE_AGENT.descriptor.id,
        chat: { id: 'c', name: 'C' },
        seed: { chatId: 'c', version: 0, files: [] },
        size: { cols: 80, rows: 24 },
        mcpUrl: 'https://grover.example.test/api/v1/mcp',
        prompts: { instructions: '', firstTurn: '' },
      })
      expect(host.holdsFolder(sessionId)).toBe(true)
      forks.at(-1)?.emit('exit', 1)
      for (let i = 0; i < 100 && !ended.includes(sessionId); i++)
        await new Promise((r) => setTimeout(r, 10))
      expect(ended).toEqual([sessionId])
      expect(host.holdsFolder(sessionId)).toBe(false)
      await expect(host.share(sessionId)).rejects.toMatchObject({ code: 'ended' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('no session folder outlives the app', () => {
  it('at launch every folder a crash left under agent-sessions is removed', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'ags-clear-')), 'agent-sessions')
    try {
      expect(clearSessionFolders(dir)).toBe(0)
      expect(existsSync(dir)).toBe(true)
      mkdirSync(join(dir, 'left-1', 'workspace'), { recursive: true })
      writeFileSync(join(dir, 'left-1', 'workspace', 'canvas.html'), 'x')
      writeFileSync(join(dir, 'stray'), 'x')
      expect(clearSessionFolders(dir)).toBe(2)
      expect(readdirSync(dir)).toEqual([])
    } finally {
      rmSync(join(dir, '..'), { recursive: true, force: true })
    }
  })
})
