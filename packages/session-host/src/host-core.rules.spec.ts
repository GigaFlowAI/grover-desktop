import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  HostRefused,
  SESSION_LIMITS,
  type HostInfo,
  type HostTextFrame,
  type TabDown,
} from '@grover/agent-session'
import type { PtyProcess, PtySource, PtySpawn } from './contracts/pty-source'
import { HostCore } from './core'
import { SCROLLBACK_CELLS, scrollbackRows, STOP_WAIT_MS, type CoreSessionSpec } from './core-parts'
import { FakeClock, FakePtySource, testNudgeText } from './testing'

// the host core over an injected PtySource (the fake one here). A
// headless xterm parses every byte the agent prints (2.5 million cells of scrollback, at most
// 50 000 lines, a replay of at most 4 MB), the owner types and sizes while a viewer can do
// neither, and a nudge is typed only once the agent is idle, one pending at most, held 5 s after
// the owner last typed.

const enc = new TextEncoder()
const dec = new TextDecoder()

const INFO: HostInfo = { kind: 'local', label: 'Test host', remoteInput: false, notices: [] }
const SPAWN: PtySpawn = {
  argv: ['agent', '--flag'],
  env: { TERM: 'xterm-256color' },
  cwd: '/w',
  size: { cols: 80, rows: 24 },
}

class Tab {
  readonly texts: HostTextFrame[] = []
  private chunks: string[] = []
  readonly sink = (f: TabDown): void => {
    if (f.kind === 'text') this.texts.push(f.frame)
    else this.chunks.push(dec.decode(f.bytes))
  }
  get screen(): string {
    return this.chunks.join('')
  }
  clear(): void {
    this.chunks = []
  }
}

const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
    return 'ok'
  } catch (e) {
    if (e instanceof HostRefused) return e.code
    throw e
  }
}

interface SetupOptions {
  /** Wraps the PTY the core is handed (a source's own behaviour: async data, flow control). */
  readonly wrap?: (raw: PtyProcess) => PtyProcess
  readonly parseHighBytes?: number
  /** Bytes the agent prints at spawn, before the core subscribes. */
  readonly atSpawn?: string
}

/**
 * A core over the fake PTY source. `prints` is the agent printing (straight into the echo PTY);
 * `written` is what the core typed into the PTY (keys, nudges, terminal replies).
 */
async function setup(over: Partial<CoreSessionSpec> = {}, o: SetupOptions = {}) {
  const fake = new FakePtySource()
  const raws: PtyProcess[] = []
  const written: string[] = []
  let listeners = 0
  const source: PtySource = {
    spawn: async (spec) => {
      const raw = await fake.spawn(spec)
      raws.push(raw)
      if (o.atSpawn) raw.write(enc.encode(o.atSpawn))
      const counted: PtyProcess = {
        ...raw,
        onData: (l) => {
          listeners++
          const off = raw.onData(l)
          return () => {
            listeners--
            off()
          }
        },
        write: (bytes) => {
          written.push(dec.decode(bytes))
          raw.write(bytes)
        },
        resize: (size) => raw.resize(size),
        kill: () => raw.kill(),
        exited: raw.exited,
      }
      return o.wrap ? o.wrap(counted) : counted
    },
  }
  const clock = new FakeClock()
  const core = new HostCore({
    source,
    clock,
    ...(o.parseHighBytes ? { parseHighBytes: o.parseHighBytes } : {}),
  })
  const exits: (number | null)[] = []
  await core.open('s1', {
    spawn: SPAWN,
    info: INFO,
    idle: { signal: 'hook', quietMs: 5_000 },
    nudgeInput: 'bracketed-paste',
    formatNudge: testNudgeText,
    onExit: (code) => exits.push(code),
    ...over,
  })
  const pty = raws[0]
  if (!pty) throw new Error('no PTY spawned')
  const owner = new Tab()
  const ownerTab = await core.attach('s1', 'input', owner.sink)
  /** The agent prints. */
  const prints = (text: string) => pty.write(enc.encode(text))
  return {
    core,
    fake,
    pty,
    clock,
    owner,
    ownerTab,
    ownerId: ownerTab.id,
    prints,
    exits,
    written,
    listeners: () => listeners,
  }
}

/** Waits for the parser (real time: the headless terminal parses on its own timers). */
const until = async (what: () => boolean, ms = 10_000): Promise<void> => {
  for (const end = Date.now() + ms; !what(); await new Promise((r) => setTimeout(r, 5)))
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms`)
}

const count = (text: string, part: string) => text.split(part).length - 1

const PASTE = (text: string) => `\x1b[200~${text}\x1b[201~\r`

describe('the core takes its PTY from an injected source', () => {
  it('the core spawns through the source it is given, with the spec as given', async () => {
    const { fake } = await setup()
    expect(fake.spawned).toEqual([SPAWN])
  })

  it('the core never imports node-pty; it imports only the headless terminal, its serializer and the contracts', () => {
    const text = ['core.ts', 'core-parts.ts', 'core-screen.ts', 'core-gate.ts']
      .map((f) => readFileSync(join(__dirname, f), 'utf8'))
      .join('\n')
    const specs = [...text.matchAll(/(?:from|import|require\()\s*['"]([^'"]+)['"]/g)].map(
      (m) => m[1],
    )
    expect(specs).not.toContain('node-pty')
    for (const s of specs)
      expect([
        '@xterm/headless',
        '@xterm/addon-serialize',
        '@grover/agent-session',
        './contracts/pty-source',
        './contracts/sandbox-provider',
        './core-parts',
        './core-screen',
        './core-gate',
      ]).toContain(s)
  })
})

describe('a headless terminal parses every byte', () => {
  it('the replay is the parsed screen, not the raw stream', async () => {
    const { core, prints } = await setup()
    prints('hello\rHE')
    const { serialized } = await core.replay('s1')
    expect(serialized).toContain('HEllo')
    expect(serialized).not.toContain('hello')
  })

  it('the scrollback is a cell budget: 2.5 million cells over the width, at most 50 000 lines', () => {
    expect(SESSION_LIMITS.scrollbackLines).toBe(50_000)
    expect(SCROLLBACK_CELLS).toBe(2_500_000)
    expect(scrollbackRows(80)).toBe(31_250)
    expect(scrollbackRows(200)).toBe(12_500)
    expect(scrollbackRows(333)).toBe(7_507)
    expect(scrollbackRows(40)).toBe(50_000)
    expect(scrollbackRows(0)).toBe(50_000)
  })

  const line = (n: number) => `L${String(n).padStart(6, '0')}`
  const lines = (to: number) => {
    let text = ''
    for (let n = 1; n <= to; n++) text += `${line(n)}\r\n`
    return text
  }

  it('at 80 columns it keeps 31 250 lines of scrollback', async () => {
    const { core, prints } = await setup()
    prints(lines(60_000))
    const { serialized } = await core.replay('s1')
    // 31 250 lines of scrollback and 24 rows, the last one the cursor's: lines 28 728 to 60 000.
    expect(serialized).toContain(line(60_000))
    expect(serialized).toContain(line(28_728))
    expect(serialized).not.toContain(line(28_727))
  })

  it('widening the terminal recomputes the scrollback and drops the oldest lines', async () => {
    const { core, prints, ownerId } = await setup()
    prints(lines(60_000))
    await core.resize('s1', ownerId, { cols: 200, rows: 24 })
    const { serialized } = await core.replay('s1')
    // 12 500 lines of scrollback at 200 columns and 24 rows: lines 47 478 to 60 000.
    expect(serialized).toContain(line(60_000))
    expect(serialized).toContain(line(47_478))
    expect(serialized).not.toContain(line(47_477))
  })

  it('a replay is at most 4 MB: the oldest scrollback goes first, the latest output stays', async () => {
    const { core, prints, ownerId } = await setup()
    await core.resize('s1', ownerId, { cols: 200, rows: 50 })
    const mark = (n: number) => `M${String(n).padStart(5, '0')}`
    let text = ''
    for (let n = 1; n <= 6_000; n++) text += `${mark(n)}${'x'.repeat(994)}\r\n`
    prints(text)
    prints('the-end-7d1')
    const { serialized } = await core.replay('s1')
    expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(SESSION_LIMITS.replayBytes)
    expect(Buffer.byteLength(serialized)).toBeGreaterThan(SESSION_LIMITS.replayBytes / 2)
    expect(serialized).toContain('the-end-7d1')
    expect(serialized).toContain(mark(6_000))
    expect(serialized).not.toContain(mark(1))
  })
})

describe('who types and whose size', () => {
  it('a viewer’s input and resize are refused at the core; nothing of theirs reaches the PTY', async () => {
    const { core, fake, owner } = await setup()
    const v = await core.attach('s1', 'view', new Tab().sink)
    expect(await refusal(core.write('s1', v.id, enc.encode('view-keys-1c4')))).toBe('view-input')
    expect(await refusal(core.resize('s1', v.id, { cols: 40, rows: 10 }))).toBe('view-resize')
    expect(await refusal(core.write('s1', 'no-such', enc.encode('x')))).toBe('no-attachment')
    expect(await refusal(core.write('no-such', v.id, enc.encode('x')))).toBe('no-session')
    expect(owner.screen).not.toContain('view-keys-1c4')
    expect(fake.sizes()).toEqual([SPAWN.size])
  })

  it('the owner’s size wins: the PTY and the screen take it, every tab is told, a late viewer renders at it', async () => {
    const { core, fake, owner, ownerId } = await setup()
    const early = new Tab()
    await core.attach('s1', 'view', early.sink)
    await core.resize('s1', ownerId, { cols: 120, rows: 40 })
    expect(fake.sizes()).toEqual([SPAWN.size, { cols: 120, rows: 40 }])
    expect(owner.texts.at(-1)).toEqual({ type: 'size', cols: 120, rows: 40, owner: true })
    expect(early.texts.at(-1)).toEqual({ type: 'size', cols: 120, rows: 40, owner: false })
    const late = new Tab()
    await core.attach('s1', 'view', late.sink)
    expect(late.texts.slice(0, 3)).toEqual([
      { type: 'host', ...INFO },
      { type: 'mode', input: false },
      { type: 'size', cols: 120, rows: 40, owner: false },
    ])
  })

  it('a size outside the protocol’s bounds is clamped to them', async () => {
    const { core, fake, ownerId } = await setup()
    await core.resize('s1', ownerId, { cols: 9_999, rows: 1 })
    expect(fake.sizes().at(-1)).toEqual({ cols: 500, rows: 5 })
  })

  it('a viewer gets bytes only while shared and not paused; a share starts from the screen', async () => {
    const { core, prints } = await setup()
    const viewer = new Tab()
    await core.attach('s1', 'view', viewer.sink)
    prints('before-share-2a7')
    expect(viewer.screen).toBe('')
    await core.share('s1')
    expect(viewer.screen).toContain('before-share-2a7')
    prints('live-5b2')
    expect(viewer.screen).toContain('live-5b2')
    await core.pause('s1')
    viewer.clear()
    prints('paused-9e3')
    expect(viewer.screen).toBe('')
  })
})

describe('the idle gate', () => {
  it('a nudge waits for the adapter’s idle signal, then is typed as a bracketed paste and Enter', async () => {
    const { core, owner } = await setup()
    await core.nudge('s1', { messages: 1, clicks: 0 })
    expect(owner.screen).toBe('')
    core.signalIdle('s1')
    expect(owner.screen).toBe(PASTE(testNudgeText({ messages: 1, clicks: 0 })))
  })

  it('with output-quiet, the agent is idle only after quietMs with no output since it last printed', async () => {
    const { core, owner, clock, prints } = await setup({
      idle: { signal: 'output-quiet', quietMs: 8_000 },
    })
    await core.nudge('s1', { messages: 2, clicks: 0 })
    // Nothing printed yet: still starting, not idle.
    clock.advance(20_000)
    expect(owner.screen).toBe('')
    prints('working')
    clock.advance(7_000)
    prints('.')
    clock.advance(7_999)
    expect(owner.screen).not.toContain('[nudge')
    clock.advance(1)
    expect(owner.screen).toContain(PASTE(testNudgeText({ messages: 2, clicks: 0 })))
  })

  it('at most one nudge pending: nudges before idle add up to one, and a typed one is gone', async () => {
    const { core, owner } = await setup()
    await core.nudge('s1', { messages: 1, clicks: 0 })
    await core.nudge('s1', { messages: 2, clicks: 3 })
    core.signalIdle('s1')
    core.signalIdle('s1')
    expect(owner.screen).toBe(PASTE(testNudgeText({ messages: 3, clicks: 3 })))
  })

  it('a nudge is held for 5 s after the owner last typed', async () => {
    // A sent line: unsent input on the prompt line holds longer.
    const { core, owner, ownerId, clock } = await setup()
    await core.write('s1', ownerId, enc.encode('half a line\r'))
    core.signalIdle('s1')
    await core.nudge('s1', { messages: 1, clicks: 0 })
    clock.advance(SESSION_LIMITS.holdAfterTypingMs - 1)
    expect(owner.screen).toBe('half a line\r')
    clock.advance(1)
    expect(owner.screen).toBe(`half a line\r${PASTE(testNudgeText({ messages: 1, clicks: 0 }))}`)
  })

  it('the owner’s Enter makes the agent busy: a nudge then waits for the next idle', async () => {
    // A long quiet fallback, so only the signal makes it idle here.
    const { core, owner, ownerId, clock } = await setup({
      idle: { signal: 'hook', quietMs: 60_000 },
    })
    core.signalIdle('s1')
    await core.write('s1', ownerId, enc.encode('go\r'))
    clock.advance(SESSION_LIMITS.holdAfterTypingMs)
    await core.nudge('s1', { messages: 1, clicks: 0 })
    expect(owner.screen).toBe('go\r')
    core.signalIdle('s1')
    expect(owner.screen).toContain('[nudge 1 0]')
  })

  it('nudges off drops the pending one and any new one; plain input types the text and Enter', async () => {
    const { core, owner } = await setup({ nudgeInput: 'plain' })
    await core.nudge('s1', { messages: 1, clicks: 0 })
    expect(await core.setNudges('s1', false)).toMatchObject({ nudges: false })
    await core.nudge('s1', { messages: 2, clicks: 0 })
    core.signalIdle('s1')
    expect(owner.screen).toBe('')
    await core.setNudges('s1', true)
    await core.nudge('s1', { messages: 4, clicks: 1 })
    expect(owner.screen).toBe(`${testNudgeText({ messages: 4, clicks: 1 })}\r`)
  })
})

describe('the end of a session', () => {
  it('an agent that exits by itself ends the session: every tab gets exit, the host hears of it', async () => {
    const { core, owner, ownerId, pty, exits } = await setup()
    await pty.kill()
    await new Promise((r) => setImmediate(r))
    expect(owner.texts.at(-1)).toEqual({ type: 'exit', code: 0 })
    expect(exits).toEqual([0])
    expect(await refusal(core.write('s1', ownerId, enc.encode('x')))).toBe('ended')
  })

  it('stop ends it once: exit to every tab, no exit callback, a second stop is no error', async () => {
    const { core, owner, exits } = await setup()
    await core.stop('s1')
    expect(owner.texts.filter((t) => t.type === 'exit')).toEqual([{ type: 'exit', code: 0 }])
    expect(exits).toEqual([])
    await expect(core.stop('s1')).resolves.toBeUndefined()
    expect(await refusal(core.replay('s1'))).toBe('ended')
  })
})

describe('what a viewer is sent', () => {
  const lines = (n: number) =>
    Array.from({ length: n }, (_, i) => `P${String(i + 1).padStart(3, '0')}\r\n`).join('')

  it('a viewer attaching while shared gets a reset and the visible screen, never the scrollback; the owner gets both', async () => {
    const { core, prints } = await setup()
    prints(lines(100))
    await core.share('s1')
    const late = new Tab()
    await core.attach('s1', 'view', late.sink)
    expect(late.screen.startsWith('\x1bc')).toBe(true)
    expect(late.screen).toContain('P100')
    expect(late.screen).not.toContain('P001')
    const second = new Tab()
    await core.attach('s1', 'input', second.sink)
    expect(second.screen).toContain('P001')
  })

  it('a resume sends a full reset before the visible screen, and nothing printed while paused', async () => {
    const { core, prints } = await setup()
    const viewer = new Tab()
    await core.attach('s1', 'view', viewer.sink)
    await core.share('s1')
    await core.pause('s1')
    viewer.clear()
    prints('while-paused-4c1')
    await core.share('s1')
    expect(viewer.screen.startsWith('\x1bc')).toBe(true)
    expect(count(viewer.screen, 'while-paused-4c1')).toBe(1)
  })

  it('a pause cancels a keyframe in flight, and the next share sends exactly one', async () => {
    const { core, prints } = await setup()
    const viewer = new Tab()
    await core.attach('s1', 'view', viewer.sink)
    const first = core.share('s1')
    prints('during-1d2')
    void core.pause('s1')
    prints('paused-7a3')
    const second = core.share('s1')
    prints('after-9b4')
    await Promise.all([first, second])
    expect(count(viewer.screen, '\x1bc')).toBe(1)
    expect(count(viewer.screen, 'during-1d2')).toBe(1)
    expect(count(viewer.screen, 'paused-7a3')).toBe(1)
    expect(viewer.screen.indexOf('after-9b4')).toBeGreaterThan(viewer.screen.indexOf('\x1bc'))
  })

  it('a tab that detaches while its keyframe is in flight is sent nothing more', async () => {
    const { core, prints } = await setup()
    const viewer = new Tab()
    const v = await core.attach('s1', 'view', viewer.sink)
    const shared = core.share('s1')
    v.detach()
    prints('after-detach-2e5')
    await shared
    expect(viewer.screen).toBe('')
  })

  it('the mouse encoding the agent asked for (1006/1016) rides on the owner’s screen and a viewer’s keyframe', async () => {
    const { core, prints } = await setup()
    prints('\x1b[?1000h\x1b[?1006h')
    expect((await core.replay('s1')).serialized.endsWith('\x1b[?1006h')).toBe(true)
    await core.share('s1')
    const viewer = new Tab()
    await core.attach('s1', 'view', viewer.sink)
    expect(viewer.screen.endsWith('\x1b[?1006h')).toBe(true)
    prints('\x1b[?1006l')
    expect((await core.replay('s1')).serialized).not.toContain('\x1b[?1006h')
  })
})

describe('tabs, sources and the parser', () => {
  it('a tab whose sink throws is dropped; the others still get every byte', async () => {
    const { core, owner, prints } = await setup()
    const bad = await core.attach('s1', 'input', (f) => {
      if (f.kind === 'bytes') throw new Error('tab gone')
    })
    prints('still-here-6f0')
    expect(owner.screen).toContain('still-here-6f0')
    expect(await refusal(core.write('s1', bad.id, enc.encode('x')))).toBe('no-attachment')
  })

  it('the owner’s terminal replies are not keystrokes, and with an input tab the headless terminal’s own replies are dropped', async () => {
    const { core, ownerId, ownerTab, written, prints } = await setup()
    core.signalIdle('s1')
    await core.write('s1', ownerId, enc.encode('\x1b[12;40R\x1b[?1;2c\x1b[I\x1b[<0;10;5M'))
    await core.nudge('s1', { messages: 1, clicks: 0 })
    expect(written.join('')).toContain('[nudge 1 0]')
    written.length = 0
    prints('\x1b[6n')
    await core.replay('s1')
    expect(written).toEqual([])
    ownerTab.detach()
    prints('\x1b[6n')
    await core.replay('s1')
    expect(written.join('')).toMatch(/\[\d+;\d+R/)
  })

  it('a newline, or a carriage return inside a bracketed paste, is not Enter', async () => {
    const { core, ownerId, clock, written } = await setup()
    core.signalIdle('s1')
    await core.write('s1', ownerId, enc.encode('a\nb\x1b[200~c\rd\x1b[201~'))
    clock.advance(SESSION_LIMITS.holdAfterTypingMs)
    // Still idle: the nudge goes as soon as the 5 s typing hold has passed.
    await core.nudge('s1', { messages: 1, clicks: 0 })
    expect(written.join('')).toContain('[nudge 1 0]')
  })

  it('an async data source and one that printed at spawn are parsed like any other', async () => {
    const asyncData = (raw: PtyProcess): PtyProcess => ({
      ...raw,
      onData: (l) => raw.onData((b) => void setImmediate(() => l(b))),
    })
    const { core, ownerId, owner } = await setup({}, { wrap: asyncData, atSpawn: 'banner-1f7\r\n' })
    await core.write('s1', ownerId, enc.encode('ping-3c2\r'))
    await until(() => owner.screen.includes('ping-3c2'))
    const { serialized } = await core.replay('s1')
    expect(serialized).toContain('banner-1f7')
    expect(serialized).toContain('ping-3c2')
  })

  it('past the parser’s high watermark a source that can pause is paused, and resumed once drained', async () => {
    const calls: string[] = []
    const flow = (raw: PtyProcess): PtyProcess => ({
      ...raw,
      pause: () => calls.push('pause'),
      resume: () => calls.push('resume'),
    })
    const { core, prints } = await setup({}, { wrap: flow, parseHighBytes: 64 * 1024 })
    prints('y'.repeat(100 * 1024))
    expect(calls).toEqual(['pause'])
    await core.replay('s1')
    await until(() => calls.length === 2)
    expect(calls).toEqual(['pause', 'resume'])
  })

  it('past the watermark a source that can’t pause has its output dropped, then every tab gets a fresh screen', async () => {
    const { core, owner, prints } = await setup({}, { parseHighBytes: 64 * 1024 })
    prints('z'.repeat(100 * 1024))
    prints('dropped-8d3')
    expect(owner.screen).not.toContain('dropped-8d3')
    await until(() => owner.screen.includes('\x1bc'))
    expect((await core.replay('s1')).serialized).not.toContain('dropped-8d3')
  })
})

describe('the idle gate after Enter, resizes and the session’s end', () => {
  it('an agent that prints nothing after the owner’s Enter is idle after quietMs', async () => {
    const { core, ownerId, clock, written } = await setup({
      idle: { signal: 'output-quiet', quietMs: 8_000 },
    })
    await core.nudge('s1', { messages: 1, clicks: 0 })
    await core.write('s1', ownerId, enc.encode('\r'))
    clock.advance(7_999)
    expect(written.join('')).not.toContain('[nudge')
    clock.advance(1)
    expect(written.join('')).toContain('[nudge 1 0]')
  })

  it('a resize to the same size is skipped; a burst is coalesced to its first and its last', async () => {
    const { core, fake, owner, ownerId, clock } = await setup()
    const frames = () => owner.texts.filter((t) => t.type === 'size').length
    const before = frames()
    await core.resize('s1', ownerId, SPAWN.size)
    expect(frames()).toBe(before)
    clock.advance(50)
    await core.resize('s1', ownerId, { cols: 90, rows: 30 })
    await core.resize('s1', ownerId, { cols: 95, rows: 31 })
    await core.resize('s1', ownerId, { cols: 100, rows: 32 })
    clock.advance(50)
    expect(fake.sizes()).toEqual([SPAWN.size, { cols: 90, rows: 30 }, { cols: 100, rows: 32 }])
    expect(owner.texts.at(-1)).toEqual({ type: 'size', cols: 100, rows: 32, owner: true })
  })

  it('after stop no timer and no data listener is left, and the session id reads as ended', async () => {
    const { core, ownerId, clock, listeners } = await setup()
    await core.write('s1', ownerId, enc.encode('x\r'))
    await core.resize('s1', ownerId, { cols: 90, rows: 30 })
    await core.nudge('s1', { messages: 1, clicks: 0 })
    await core.stop('s1')
    expect(clock.pending()).toBe(0)
    expect(listeners()).toBe(0)
    expect(await refusal(core.nudge('s1', { messages: 1, clicks: 0 }))).toBe('ended')
  })

  it('after the agent exits by itself no timer and no data listener is left', async () => {
    const { core, ownerId, clock, listeners, pty } = await setup()
    await core.write('s1', ownerId, enc.encode('x\r'))
    await pty.kill()
    await new Promise((r) => setImmediate(r))
    expect(clock.pending()).toBe(0)
    expect(listeners()).toBe(0)
  })

  it('stop gives up on a PTY that never exits after its wait, and ends the session anyway', async () => {
    const stuck = (raw: PtyProcess): PtyProcess => ({
      ...raw,
      kill: () => Promise.resolve(),
      exited: new Promise(() => undefined),
    })
    const { core, owner, clock } = await setup({}, { wrap: stuck })
    const stopping = core.stop('s1')
    clock.advance(STOP_WAIT_MS)
    await stopping
    expect(owner.texts.at(-1)).toEqual({ type: 'exit', code: null })
    expect(clock.pending()).toBe(0)
  })

  it('a session id is taken from the moment it is opened, before its PTY exists', async () => {
    const core = new HostCore({ source: new FakePtySource(), clock: new FakeClock() })
    const spec: CoreSessionSpec = {
      spawn: SPAWN,
      info: INFO,
      idle: { signal: 'hook', quietMs: 5_000 },
      nudgeInput: 'plain',
      formatNudge: testNudgeText,
    }
    const one = core.open('dup', spec)
    await expect(core.open('dup', spec)).rejects.toThrow('session id in use')
    await one
  })
})
