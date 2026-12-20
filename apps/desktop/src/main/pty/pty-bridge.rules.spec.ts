import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  PTY_TAIL_MAX,
  PTY_UNACKED_MAX,
  type PtyData,
  type PtyExit,
  type PtySignal,
} from '../../contracts/pty'
import { createPtyBridge, PTY_MAX_LIVE } from './pty-bridge'
import { keepTail } from './pty-tail'
import type { PtyOpen } from './pty-host-protocol'
import type { PtyLeftoverClear } from './pty-leftovers'
import { createPtyFolders } from './pty-folders'
import { openPty } from './pty-process'
import {
  bridgeUnderTest,
  bundlePtyTestHost,
  fakeAllowList,
  fakePty,
  forkPtyLauncher,
  planFor,
  until,
  type BridgeUnderTest,
} from './testing'

// The main process's side of pty@1: spawn by grant, attach with the raw tail, one controller,
// write, resize, kill, list for the bound account, acks and backpressure, exit and signal events,
// and the page going while the PTYs run on.

jest.setTimeout(20_000)

const DANA = 'acct-dana'
const LEE = 'acct-lee'
const GRANT = 'q3J9vB0xL2mN7pR4sT6uW8yZ1aC3eG5iK7oQ9dF2hJ4'
const GRANT_B = 'r4K0wC1yM3nO8qS5tU7vX9zA2bD4fH6jL8pR0eG3iK5'
const SIZE = { cols: 80, rows: 24 }
const enc = new TextEncoder()
const dec = new TextDecoder()

let t: BridgeUnderTest
afterEach(() => t?.remove())

const spawned = async (b: BridgeUnderTest, grant = GRANT): Promise<string> => {
  const r = await b.bridge.spawn(grant, SIZE)
  if (!('ok' in r) || !r.ok) throw new Error(`not spawned: ${JSON.stringify(r)}`)
  return r.ptyId
}

describe('pty@1 runs a plan by grant and moves bytes, sizes, exits and signals', () => {
  it('spawn redeems the grant, starts the plan in its folder and answers the PTY and its session', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const r = await t.bridge.spawn(GRANT, SIZE)
    expect(r).toEqual({ ok: true, ptyId: 'pty-1', session: 'row-7d3e' })
    expect(t.grants).toEqual([GRANT])
    const open = t.ptys[0]?.open
    const folder = join(t.folders.dir, 'pty-1')
    expect(open).toMatchObject({
      file: '/login/bin/claude',
      args: ['--mcp-config', join(folder, 'config', 'mcp.json')],
      cwd: join(folder, 'workspace'),
      size: SIZE,
      signals: [{ name: 'idle', file: join(folder, 'config', 'idle') }],
    })
    expect(open?.env).toMatchObject({
      CLAUDE_CONFIG_DIR: join(folder, 'config'),
      GROVER_SESSION_TOKEN: 'tok-91b',
      ANTHROPIC_API_KEY: 'sk-own',
      TERM: 'xterm-256color',
      PATH: '/login/bin:/usr/bin',
    })
    expect(readFileSync(join(folder, 'config', 'mcp.json'), 'utf8')).toBe(
      JSON.stringify({ dir: join(folder, 'workspace') }),
    )
  })

  it('with no account named, spawn is refused before any grant is spent', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    expect(await t.bridge.spawn(GRANT, SIZE)).toEqual({ code: 'invalid' })
    expect(t.grants).toEqual([])
  })

  it('the page’s IPC write, resize and kill reach the PTY; its exit is an event and the folder goes', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    const exits: PtyExit[] = []
    t.bridge.onExit((e) => exits.push(e))
    expect(await t.bridge.write(id, enc.encode('hi'))).toBeNull()
    expect(await t.bridge.resize(id, { cols: 100, rows: 30 })).toBeNull()
    const p = t.ptys[0]
    expect(p?.written.map((b) => dec.decode(b))).toEqual(['hi'])
    expect(p?.sizes).toEqual([{ cols: 100, rows: 30 }])
    expect(await t.bridge.list()).toEqual([
      { ptyId: id, session: 'row-7d3e', size: { cols: 100, rows: 30 } },
    ])
    expect(await t.bridge.kill(id)).toBeNull()
    expect(p?.killed).toBe(1)
    await until(() => exits.length === 1 && !existsSync(join(t.folders.dir, id)))
    expect(exits).toEqual([{ ptyId: id, code: null }])
    expect(await t.bridge.list()).toEqual([])
    expect(await t.bridge.write(id, enc.encode('late'))).toEqual({ code: 'not_found' })
  })

  it('the agent exiting on its own reports its code', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    const exits: PtyExit[] = []
    t.bridge.onExit((e) => exits.push(e))
    t.ptys[0]?.exit(3)
    await until(() => exits.length === 1)
    expect(exits).toEqual([{ ptyId: id, code: 3 }])
  })

  it('a touched signal file reaches the page as the plan named it', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    const signals: PtySignal[] = []
    t.bridge.onSignal((s) => signals.push(s))
    t.ptys[0]?.touch('idle')
    expect(signals).toEqual([{ ptyId: id, name: 'idle' }])
  })

  it(`at most ${PTY_MAX_LIVE} PTYs live; the next is refused busy and its grant is not spent`, async () => {
    const plans = Object.fromEntries(
      Array.from({ length: PTY_MAX_LIVE + 1 }, (_, i) => [`${GRANT.slice(0, -1)}${i}`, planFor()]),
    )
    t = bridgeUnderTest({ plans })
    await t.bridge.account(DANA)
    const grants = Object.keys(plans)
    for (const g of grants.slice(0, PTY_MAX_LIVE)) await spawned(t, g)
    expect(await t.bridge.spawn(grants[PTY_MAX_LIVE] as string, SIZE)).toEqual({
      ok: false,
      refused: 'busy',
    })
    expect(t.grants).toHaveLength(PTY_MAX_LIVE)
  })

  it("another account's or an unknown PTY is not_found for every call", async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    await t.bridge.account(null, 'unauthorized') // the PTY runs on, but no one is bound
    for (const call of [
      () => t.bridge.attach(id),
      () => t.bridge.write(id, enc.encode('x')),
      () => t.bridge.resize(id, SIZE),
      () => t.bridge.kill(id),
      () => t.bridge.chat(id, 'x\n'),
      () => t.bridge.ack(id, 1),
      () => t.bridge.attach('pty-unknown'),
    ])
      expect(await call()).toEqual({ code: 'not_found' })
    expect(await t.bridge.list()).toEqual([])
    expect(t.ptys[0]?.killed).toBe(0)
  })

  it('chat appends each delivery to chat.md in the PTY’s config folder, and only for its own account', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    const file = join(t.dir, 'agent-ptys', 'pty-1', 'config', 'chat.md')
    expect(existsSync(file)).toBe(false)
    expect(await t.bridge.chat(id, '<message from="Priya" at="t">one</message>\n')).toBeNull()
    expect(await t.bridge.chat(id, '<message from="Dana" at="t">two</message>\n')).toBeNull()
    expect(readFileSync(file, 'utf8')).toBe(
      '<message from="Priya" at="t">one</message>\n<message from="Dana" at="t">two</message>\n',
    )
    expect(await t.bridge.chat('pty-unknown', 'x\n')).toEqual({ code: 'not_found' })
  })

  it('probe answers only for an allow-listed name', async () => {
    t = bridgeUnderTest({ installed: { claude: '/login/bin/claude' } })
    expect(await t.bridge.probe('claude')).toEqual({ found: true, version: '2.0.14' })
    expect(await t.bridge.probe('bash')).toEqual({ found: false })
  })
})

describe('attach answers the raw tail, then live data, one controller at a time', () => {
  it('attach answers what the PTY printed before it, then live bytes flow to the page', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    t.ptys[0]?.print('before-attach ')
    const data: PtyData[] = []
    t.bridge.onData((d) => data.push(d))
    const a = await t.bridge.attach(id)
    expect('tail' in a && dec.decode(a.tail)).toBe('before-attach ')
    expect(data).toEqual([]) // nothing went out while no one was attached
    t.ptys[0]?.print('live')
    expect(data.map((d) => [d.ptyId, dec.decode(d.bytes)])).toEqual([[id, 'live']])
  })

  it('the tail keeps only the last 1 MB of raw output', () => {
    let kept = { chunks: [] as Uint8Array[], total: 0 }
    for (let i = 0; i < 5; i++)
      kept = keepTail(kept.chunks, kept.total, new Uint8Array(300 * 1024).fill(i), PTY_TAIL_MAX)
    expect(kept.total).toBe(PTY_TAIL_MAX)
    expect(kept.chunks.reduce((n, c) => n + c.byteLength, 0)).toBe(PTY_TAIL_MAX)
    expect(kept.chunks.at(-1)?.[0]).toBe(4)
    const huge = keepTail([], 0, new Uint8Array(PTY_TAIL_MAX + 10).fill(9), PTY_TAIL_MAX)
    expect(huge.total).toBe(PTY_TAIL_MAX)
  })

  it('the page reloads; the PTY runs on, list names it, and the new page attaches from the tail and resizes', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    await t.bridge.attach(id)
    t.ptys[0]?.print('screen-1 ')
    // The page goes (a deploy, a crash): its attachment is dropped, the PTY keeps running.
    t.bridge.dropPage()
    expect(t.ptys[0]?.killed).toBe(0)
    expect(await t.bridge.list()).toEqual([]) // no account named yet by the new page
    t.ptys[0]?.print('while-away')
    // The new page names its account, lists, attaches from the tail and sends a resize.
    await t.bridge.account(DANA)
    expect(t.ptys[0]?.killed).toBe(0)
    const listed = await t.bridge.list()
    expect(listed).toEqual([{ ptyId: id, session: 'row-7d3e', size: SIZE }])
    const a = await t.bridge.attach(id)
    expect('tail' in a && dec.decode(a.tail)).toBe('screen-1 while-away')
    expect(await t.bridge.resize(id, { cols: 120, rows: 40 })).toBeNull()
    expect(t.ptys[0]?.sizes).toEqual([{ cols: 120, rows: 40 }])
  })

  it('a second attach replaces the first: its unacked count no longer holds the PTY', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    await t.bridge.attach(id)
    t.ptys[0]?.print(new Uint8Array(PTY_UNACKED_MAX))
    expect(t.ptys[0]?.isPaused()).toBe(true)
    await t.bridge.attach(id)
    expect(t.ptys[0]?.isPaused()).toBe(false)
  })
})

describe('backpressure by acks', () => {
  it('past 1 MB unacked the PTY stops being read, and the next ack resumes it', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    await t.bridge.attach(id)
    const p = t.ptys[0]
    const chunk = new Uint8Array(256 * 1024)
    for (let i = 0; i < 3; i++) p?.print(chunk)
    expect(p?.isPaused()).toBe(false)
    p?.print(chunk) // 1 MB unacked: the agent now blocks on a full PTY
    expect(p?.isPaused()).toBe(true)
    expect(p?.flow).toEqual(['pause'])
    await t.bridge.ack(id, 256 * 1024)
    expect(p?.isPaused()).toBe(false)
    expect(p?.flow).toEqual(['pause', 'resume'])
  })

  it('the page acking nothing holds the PTY paused; nothing piles up but the 1 MB tail', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    await t.bridge.attach(id)
    const p = t.ptys[0]
    const sent: number[] = []
    t.bridge.onData((d) => sent.push(d.bytes.byteLength))
    p?.print(new Uint8Array(PTY_UNACKED_MAX))
    expect(p?.isPaused()).toBe(true)
    // A message already in flight from the PTY's process still reaches the page; nothing is kept.
    p?.print(new Uint8Array(1024))
    expect(sent).toEqual([PTY_UNACKED_MAX, 1024])
    await t.bridge.ack(id, 1024)
    expect(p?.isPaused()).toBe(true) // still past 1 MB
    await t.bridge.ack(id, 2 ** 31 - 1) // more than was sent is read as all
    expect(p?.isPaused()).toBe(false)
  })

  it('the page going resumes reading; with no controller only the tail keeps output', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    await t.bridge.attach(id)
    t.ptys[0]?.print(new Uint8Array(PTY_UNACKED_MAX))
    expect(t.ptys[0]?.isPaused()).toBe(true)
    t.bridge.dropPage()
    expect(t.ptys[0]?.isPaused()).toBe(false)
    expect(await t.bridge.ack(id, 1)).toEqual({ code: 'not_found' })
  })
})

describe('the quit kills every PTY, those starting included', () => {
  /** A bridge whose starts wait for the spec to let them through. */
  function gated() {
    const opens: Array<() => void> = []
    t = bridgeUnderTest({
      plans: { [GRANT]: planFor(), [GRANT_B]: planFor() },
      options: {
        start: (open) =>
          new Promise((resolve) => {
            opens.push(() => {
              const p = fakePty(open)
              t.ptys.push(p)
              resolve(p)
            })
          }),
      },
    })
    return opens
  }

  it('a spawn in flight when the quit begins is killed as it opens, its folder gone', async () => {
    const opens = gated()
    await t.bridge.account(DANA)
    const spawning = t.bridge.spawn(GRANT, SIZE)
    await until(() => opens.length === 1)
    const quitting = t.bridge.killAll(2_000)
    expect(await t.bridge.spawn(GRANT_B, SIZE)).toEqual({ ok: false, refused: 'busy' })
    opens[0]?.()
    expect(await spawning).toEqual({ ok: false, refused: 'busy' })
    await quitting
    expect(t.ptys[0]?.forced).toBe(true)
    expect(t.bridge.liveIds()).toEqual([])
    expect(existsSync(join(t.folders.dir, 'pty-1'))).toBe(false)
  })

  it('a start that outlasts the quit’s wait is still killed when it opens', async () => {
    const opens = gated()
    await t.bridge.account(DANA)
    const spawning = t.bridge.spawn(GRANT, SIZE)
    await until(() => opens.length === 1)
    await t.bridge.killAll(10) // the wait runs out first; spawns work again after it
    opens[0]?.()
    expect(await spawning).toEqual({ ok: false, refused: 'busy' })
    expect(t.ptys[0]?.forced).toBe(true)
  })

  it('a quit that was cancelled and comes again kills the PTYs started in between', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor(), [GRANT_B]: planFor() } })
    await t.bridge.account(DANA)
    await spawned(t, GRANT)
    await t.bridge.killAll(50)
    expect(t.ptys[0]?.forced).toBe(true)
    const later = await spawned(t, GRANT_B) // the quit was cancelled: the app runs on
    await t.bridge.killAll(50)
    expect(t.ptys[1]?.forced).toBe(true)
    expect(t.bridge.liveIds()).not.toContain(later)
  })
})

describe('a signed-out page hears nothing of the PTYs it leaves running', () => {
  it('unauthorized keeps the PTY running but detached: its bytes go only to the tail', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    const got: string[] = []
    t.bridge.onData((d) => got.push(dec.decode(d.bytes)))
    await t.bridge.attach(id)
    t.ptys[0]?.print('before ')
    await t.bridge.account(null, 'unauthorized')
    t.ptys[0]?.print('while-signed-out')
    expect(got).toEqual(['before '])
    expect(t.ptys[0]?.killed).toBe(0)
    await t.bridge.account(DANA)
    const back = await t.bridge.attach(id)
    if ('code' in back) throw new Error(back.code)
    expect(dec.decode(back.tail)).toBe('before while-signed-out')
  })
})

describe('one utilityProcess per PTY over node-pty (here a Node child, real node-pty)', () => {
  let host: Awaited<ReturnType<typeof bundlePtyTestHost>>
  let launcher: ReturnType<typeof forkPtyLauncher>
  beforeAll(async () => {
    host = await bundlePtyTestHost()
    launcher = forkPtyLauncher(host.file)
  })
  afterAll(() => {
    launcher.killAll()
    host.remove()
  })

  it('a test shell runs in its own process: bytes both ways, a signal file, its exit', async () => {
    t = bridgeUnderTest()
    const folders = createPtyFolders(join(t.dir, 'real'))
    const bridge = createPtyBridge({
      allowList: fakeAllowList({ sh: '/bin/sh' }, ['sh']),
      redeem: () =>
        Promise.resolve({
          ok: true,
          plan: planFor({
            binary: 'sh',
            argv: [],
            env: {},
            inherit: [],
            files: [],
            signals: [{ name: 'idle', file: 'idle' }],
          }),
        }),
      folders,
      start: (open) => openPty(launcher.launch(), open),
      env: { HOME: t.dir, PATH: '/usr/bin:/bin' },
    })
    await bridge.account(DANA)
    const r = await bridge.spawn(GRANT, SIZE)
    if (!('ok' in r) || !r.ok) throw new Error('not spawned')
    const out: string[] = []
    const signals: string[] = []
    const exits: PtyExit[] = []
    bridge.onData((d) => out.push(dec.decode(d.bytes)))
    bridge.onSignal((s) => signals.push(s.name))
    bridge.onExit((e) => exits.push(e))
    await bridge.attach(r.ptyId)
    expect(launcher.children).toHaveLength(1)
    await bridge.write(r.ptyId, enc.encode('echo pty-$((40+2)) > /dev/null; echo pty-$((6*7))\n'))
    await until(() => out.join('').includes('pty-42'))
    await bridge.write(
      r.ptyId,
      enc.encode(`touch "${join(folders.dir, r.ptyId, 'config', 'idle')}"\n`),
    )
    await until(() => signals.includes('idle'))
    await bridge.write(r.ptyId, enc.encode('exit 7\n'))
    await until(() => exits.length === 1)
    expect(exits).toEqual([{ ptyId: r.ptyId, code: 7 }])
    await until(() => !existsSync(join(folders.dir, r.ptyId)))
    expect(launcher.output.join('')).toBe('') // nothing the PTY prints reaches stdio
  })

  it('another account takes over: the previous PTY’s process group is killed', async () => {
    t = bridgeUnderTest()
    const folders = createPtyFolders(join(t.dir, 'real'))
    const bridge = createPtyBridge({
      allowList: fakeAllowList({ sh: '/bin/sh' }, ['sh']),
      redeem: () =>
        Promise.resolve({
          ok: true,
          plan: planFor({ binary: 'sh', argv: [], env: {}, inherit: [], files: [], signals: [] }),
        }),
      folders,
      start: (open) => openPty(launcher.launch(), open),
      env: { HOME: t.dir, PATH: '/usr/bin:/bin' },
    })
    await bridge.account(DANA)
    const r = await bridge.spawn(GRANT_B, SIZE)
    if (!('ok' in r) || !r.ok) throw new Error('not spawned')
    await bridge.account(LEE)
    await until(() => bridge.liveIds().length === 0)
    expect(await bridge.list()).toEqual([])
  })

  it('the agent exits on its own: what it left running (SIGHUP ignored) dies with its group', async () => {
    t = bridgeUnderTest()
    const folders = createPtyFolders(join(t.dir, 'real'))
    const bridge = createPtyBridge({
      allowList: fakeAllowList({ sh: '/bin/sh' }, ['sh']),
      redeem: () =>
        Promise.resolve({
          ok: true,
          plan: planFor({
            binary: 'sh',
            // The agent leaves its background job and waits for a line before it exits, so the spec
            // has attached and read the pid first (no sleep to outrun).
            argv: ['-c', "trap '' HUP; sleep 60 & echo bg=$!; read _; exit 0"],
            env: {},
            inherit: [],
            files: [],
            signals: [{ name: 'idle', file: 'hooks/deep/idle' }],
          }),
        }),
      folders,
      start: (open) => openPty(launcher.launch(), open),
      env: { HOME: t.dir, PATH: '/usr/bin:/bin' },
    })
    await bridge.account(DANA)
    const out: string[] = []
    const exits: PtyExit[] = []
    bridge.onData((d) => out.push(dec.decode(d.bytes)))
    bridge.onExit((e) => exits.push(e))
    const r = await bridge.spawn(GRANT, SIZE)
    if (!('ok' in r) || !r.ok) throw new Error('not spawned')
    // Output from before the attach comes back in `tail`, not as data events: under load the
    // agent has often printed its pid by then.
    const a = await bridge.attach(r.ptyId)
    if (!('tail' in a)) throw new Error('not attached')
    out.push(dec.decode(a.tail))
    await until(() => /bg=\d+/.test(out.join('')))
    const bg = Number(/bg=(\d+)/.exec(out.join(''))?.[1])
    expect(bg).toBeGreaterThan(1)
    await bridge.write(r.ptyId, enc.encode('\n'))
    await until(() => exits.length === 1)
    const alive = (): boolean => {
      try {
        process.kill(bg, 0)
        return true
      } catch {
        return false
      }
    }
    await until(() => !alive(), 8_000)
  })
})

describe('the developer, 2026-12-16: an agent’s leftovers are cleared before its PTY folder goes', () => {
  /** Each clear, with whether the PTY's folder was still there when it ran. */
  const recorder = (folderOf: (open: PtyOpen) => string) => {
    const seen: { how: 'now' | 'whenGone'; folder: boolean; pid?: number }[] = []
    const leftovers: PtyLeftoverClear = {
      now: (open) => void seen.push({ how: 'now', folder: existsSync(folderOf(open)) }),
      whenGone: (open, pid) => {
        seen.push({ how: 'whenGone', folder: existsSync(folderOf(open)), pid })
        return Promise.resolve()
      },
    }
    return { seen, leftovers }
  }
  const folderOf = (open: PtyOpen): string => join(open.cwd, '..')

  it('on its exit: the leftovers once its group is gone, then the folder', async () => {
    const r = recorder(folderOf)
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() }, options: { leftovers: r.leftovers } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    t.ptys[0]?.exit(0)
    await until(() => !existsSync(join(t.folders.dir, id)))
    expect(r.seen).toEqual([{ how: 'whenGone', folder: true, pid: 5000 }])
  })

  it('at a quit: the leftovers at once, then the folder, before anything is awaited', async () => {
    const r = recorder(folderOf)
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() }, options: { leftovers: r.leftovers } })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    const quitting = t.bridge.killAll(50)
    expect(r.seen).toEqual([{ how: 'now', folder: true }])
    expect(existsSync(join(t.folders.dir, id))).toBe(false)
    await quitting
  })

  it('a clear that throws still lets the folder go, and says so in the log', async () => {
    const logs: string[] = []
    const leftovers: PtyLeftoverClear = {
      now: () => {
        throw new Error('disk')
      },
      whenGone: () => Promise.reject(new Error('disk')),
    }
    t = bridgeUnderTest({
      plans: { [GRANT]: planFor() },
      options: { leftovers, log: (e) => void logs.push(e) },
    })
    await t.bridge.account(DANA)
    const id = await spawned(t)
    t.ptys[0]?.exit(0)
    await until(() => !existsSync(join(t.folders.dir, id)))
    expect(logs).toContain('pty_leftovers_failed')
  })
})
