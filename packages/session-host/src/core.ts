import {
  HostRefused,
  type Attachment,
  type NudgeChange,
  type Replay,
  type Role,
  type SessionStatus,
  type TabDown,
  type TermSize,
} from '@grover/agent-session'
import type { PtyProcess } from './contracts/pty-source'
import {
  clamp,
  ENDED_KEPT,
  exitCode,
  PARSE_HIGH_BYTES,
  RESIZE_MS,
  settle,
  STOP_WAIT_MS,
  systemClock,
  typedNudge,
  type CoreClock,
  type CoreSessionSpec,
  type HostCoreOptions,
} from './core-parts'
import { NudgeGate } from './core-gate'
import { Screen } from './core-screen'

// The host core: the one session engine both hosts run (LocalHost over node-pty, SandboxHost over
// node-pty in the box or a provider's PTY). It owns no PTY library: the host injects a PtySource.
//
//   PtySource ─▶ pty bytes ─┬─▶ Screen: @xterm/headless (50 000 lines), serialize, backlog count
//                           ├─▶ input tabs: always (attach: screen and scrollback ≤ 4 MB)
//                           ├─▶ view tabs: while shared and not paused (attach, share: reset + visible screen)
//                           └─▶ idle gate (the adapter's signal, or quietMs with no output)
//   input tab ─▶ write (replies aren't keys) · resize (coalesced) ─▶ pty    view tab ─▶ refused
//   nudge ─▶ one pending ─▶ idle, and 5 s since the owner's last key ─▶ typed inert into the pty
//
// `replay()` is the owner's (screen and scrollback). The replay stored for a shared session comes
// from the relay's window of what viewers were sent, never from `replay()`. The core logs nothing
// and writes no file; a refusal carries a code only.

interface Tab {
  readonly id: string
  readonly role: Role
  readonly sink: (f: TabDown) => void
  /** Live bytes held while this tab's screen is taken; sent right after it. */
  pending: Uint8Array[] | null
  /** Bumped by every keyframe, pause and drop: a keyframe sends only if it is still the latest. */
  gen: number
}

interface Session {
  readonly id: string
  readonly spec: CoreSessionSpec
  readonly pty: PtyProcess
  readonly screen: Screen
  readonly tabs: Map<string, Tab>
  unsubscribe: () => void
  size: TermSize
  nextSize: TermSize | null
  cancelResize: (() => void) | null
  shared: boolean
  paused: boolean
  ended: boolean
  stopping: boolean
  /** Over the parser's watermark: the source paused, or its output dropped until a fresh screen. */
  throttle: 'paused' | 'dropping' | null
  readonly gate: NudgeGate
}

const enc = new TextEncoder()
const noop = (): void => undefined

export class HostCore {
  private readonly sessions = new Map<string, Session>()
  private readonly opening = new Set<string>()
  private readonly ended = new Set<string>()
  private readonly clock: CoreClock
  private readonly high: number
  private seq = 0

  constructor(private readonly o: HostCoreOptions) {
    this.clock = o.clock ?? systemClock
    this.high = o.parseHighBytes ?? PARSE_HIGH_BYTES
  }

  /** Spawns the agent through the source, in a PTY whose every byte a headless terminal parses. */
  async open(sessionId: string, spec: CoreSessionSpec): Promise<void> {
    if ([this.sessions, this.opening, this.ended].some((ids) => ids.has(sessionId)))
      throw new Error('session id in use')
    this.opening.add(sessionId)
    const size = clamp(spec.spawn.size)
    let pty: PtyProcess
    try {
      pty = await this.o.source.spawn({ ...spec.spawn, size })
    } finally {
      this.opening.delete(sessionId)
    }
    const s: Session = {
      id: sessionId,
      spec,
      pty,
      screen: new Screen(size, this.high / 8, {
        // The owner's own terminal answers the agent's queries; the core answers only with none.
        reply: (data) => {
          const owner = [...s.tabs.values()].some((t) => t.role === 'input')
          if (!s.ended && !owner) pty.write(enc.encode(data))
        },
        drained: () => this.drained(s),
      }),
      tabs: new Map(),
      unsubscribe: noop,
      size,
      nextSize: null,
      cancelResize: null,
      shared: false,
      paused: false,
      ended: false,
      stopping: false,
      throttle: null,
      gate: new NudgeGate(this.clock, spec.idle.quietMs, (change) =>
        pty.write(enc.encode(typedNudge(spec.nudgeInput, spec.formatNudge(change)))),
      ),
    }
    this.sessions.set(sessionId, s)
    s.unsubscribe = pty.onData((bytes) => this.output(s, bytes))
    void pty.exited.then(
      (e) => this.end(s, exitCode(e)),
      () => this.end(s, null),
    )
  }

  /** `host`, `mode`, `size`, then (when it may see) its screen as bytes, then live bytes. */
  async attach(sessionId: string, role: Role, sink: (f: TabDown) => void): Promise<Attachment> {
    const s = this.live(sessionId)
    const tab: Tab = { id: `a-${++this.seq}`, role, sink, pending: null, gen: 0 }
    s.tabs.set(tab.id, tab)
    const input = role === 'input'
    const sent =
      this.send(s, tab, { kind: 'text', frame: { type: 'host', ...s.spec.info } }) &&
      this.send(s, tab, { kind: 'text', frame: { type: 'mode', input } }) &&
      this.send(s, tab, { kind: 'text', frame: { type: 'size', ...s.size, owner: input } })
    if (sent && this.sees(s, tab))
      await this.keyframe(s, tab, input ? () => s.screen.full() : () => s.screen.visible())
    return { id: tab.id, role, detach: () => this.drop(s, tab) }
  }

  /** The owner's bytes into the PTY; a viewer's are refused. Terminal replies are not keystrokes. */
  write(sessionId: string, attachmentId: string, bytes: Uint8Array): Promise<void> {
    return settle(() => {
      const s = this.live(sessionId)
      if (!this.isInput(s, attachmentId)) throw new HostRefused('view-input')
      s.gate.input(bytes)
      s.pty.write(bytes)
    })
  }

  /** Counts in: one pending at most, typed once the agent is idle and the owner has paused. */
  nudge(sessionId: string, change: NudgeChange): Promise<void> {
    return settle(() => this.live(sessionId).gate.nudge(change))
  }

  /** The owner's size wins. The first change applies at once; a burst's last one 50 ms later. */
  resize(sessionId: string, attachmentId: string, size: TermSize): Promise<void> {
    return settle(() => {
      const s = this.live(sessionId)
      if (!this.isInput(s, attachmentId)) throw new HostRefused('view-resize')
      const next = clamp(size)
      if (s.cancelResize) {
        s.nextSize = next
        return
      }
      if (!this.applySize(s, next)) return
      s.cancelResize = this.clock.after(RESIZE_MS, () => {
        s.cancelResize = null
        const last = s.nextSize
        s.nextSize = null
        if (last) this.applySize(s, last)
      })
    })
  }

  /** Viewers see bytes again (or for the first time), from a reset and the visible screen. */
  async share(sessionId: string): Promise<SessionStatus> {
    const s = this.live(sessionId)
    const seen = s.shared && !s.paused
    s.shared = true
    s.paused = false
    if (!seen) {
      const viewers = [...s.tabs.values()].filter((t) => t.role === 'view')
      await Promise.all(viewers.map((t) => this.keyframe(s, t, () => s.screen.visible())))
    }
    return this.status(s)
  }

  /** Stops bytes to viewers, a keyframe in flight included. */
  pause(sessionId: string): Promise<SessionStatus> {
    return settle(() => {
      const s = this.live(sessionId)
      if (!s.shared) return this.status(s)
      s.paused = true
      for (const t of s.tabs.values()) if (t.role === 'view') this.drop(s, t, true)
      return this.status(s)
    })
  }

  setNudges(sessionId: string, on: boolean): Promise<SessionStatus> {
    return settle(() => {
      const s = this.live(sessionId)
      s.gate.setOn(on)
      return this.status(s)
    })
  }

  /** Ends the agent; every tab gets `exit`. Gives up waiting after `STOP_WAIT_MS`. */
  async stop(sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId)
    if (!s || s.ended) return
    s.stopping = true
    let cancel = noop
    const waited = new Promise<null>(
      (r) => (cancel = this.clock.after(STOP_WAIT_MS, () => r(null))),
    )
    const exited = s.pty.exited.then(exitCode, () => null)
    // A kill that throws or never settles: the wait still ends the session.
    void Promise.resolve()
      .then(() => s.pty.kill())
      .catch(noop)
    const code = await Promise.race([exited, waited])
    cancel()
    this.end(s, code)
  }

  /** The owner's screen and scrollback, at most `replayBytes`. Never what viewers are sent. */
  async replay(sessionId: string): Promise<Replay> {
    const s = this.live(sessionId)
    let serialized = ''
    if (!(await s.screen.parsed(() => (serialized = s.screen.full()))))
      throw new HostRefused('ended')
    return { serialized }
  }

  /** The adapter's idle signal (its hook or notify program) fired: the agent waits for input. */
  signalIdle(sessionId: string): void {
    const s = this.sessions.get(sessionId)
    if (s && !s.ended) s.gate.signalIdle()
  }

  private live(sessionId: string): Session {
    const s = this.sessions.get(sessionId)
    if (s && !s.ended) return s
    if (s || this.ended.has(sessionId)) throw new HostRefused('ended')
    throw new HostRefused('no-session')
  }

  /** Whether the attachment is an input tab; `no-attachment` when it isn't one of this session's. */
  private isInput(s: Session, attachmentId: string): boolean {
    const tab = s.tabs.get(attachmentId)
    if (!tab) throw new HostRefused('no-attachment')
    return tab.role === 'input'
  }

  private status(s: Session): SessionStatus {
    return { shared: s.shared, paused: s.paused, nudges: s.gate.nudges, ended: s.ended }
  }

  private sees(s: Session, t: Tab): boolean {
    return t.role === 'input' || (s.shared && !s.paused)
  }

  /** One tab's frame; a tab whose sink throws is dropped, never the session. */
  private send(s: Session, t: Tab, frame: TabDown): boolean {
    try {
      t.sink(frame)
      return true
    } catch {
      this.drop(s, t)
      return false
    }
  }

  /** Drops a tab, or (`keep`) only cancels its keyframe in flight. */
  private drop(s: Session, t: Tab, keep = false): void {
    if (!keep) s.tabs.delete(t.id)
    t.gen++
    t.pending = null
  }

  private applySize(s: Session, next: TermSize): boolean {
    if (next.cols === s.size.cols && next.rows === s.size.rows) return false
    s.size = next
    s.pty.resize(next)
    s.screen.resize(next)
    for (const t of s.tabs.values())
      this.send(s, t, { kind: 'text', frame: { type: 'size', ...next, owner: t.role === 'input' } })
    return true
  }

  /** The agent printed: parsed and sent on, unless the parser is too far behind; quiet restarted. */
  private output(s: Session, bytes: Uint8Array): void {
    if (s.ended || s.throttle === 'dropping') return
    s.screen.write(bytes)
    for (const t of s.tabs.values()) {
      if (!this.sees(s, t)) continue
      if (t.pending) t.pending.push(bytes)
      else this.send(s, t, { kind: 'bytes', bytes })
    }
    if (!s.throttle && s.screen.backlog > this.high) {
      s.throttle = s.pty.pause ? 'paused' : 'dropping'
      s.pty.pause?.()
    }
    s.gate.output()
  }

  /** The parser caught up: a paused source reads again; after a drop every tab gets a fresh screen. */
  private drained(s: Session): void {
    if (s.ended || !s.throttle) return
    const was = s.throttle
    s.throttle = null
    if (was === 'paused') return s.pty.resume?.()
    for (const t of s.tabs.values())
      if (this.sees(s, t)) void this.keyframe(s, t, () => s.screen.visible())
  }

  /** Sends a screen once every byte read so far is parsed; bytes that come meanwhile follow it. */
  private async keyframe(s: Session, t: Tab, screen: () => string): Promise<void> {
    const gen = ++t.gen
    const held: Uint8Array[] = []
    t.pending = held
    await s.screen.parsed(() => {
      if (t.gen !== gen || s.tabs.get(t.id) !== t) return
      t.pending = null
      if (!this.send(s, t, { kind: 'bytes', bytes: enc.encode(screen()) })) return
      for (const bytes of held) if (!this.send(s, t, { kind: 'bytes', bytes })) return
    })
    if (t.gen === gen) t.pending = null
  }

  private end(s: Session, code: number | null): void {
    if (s.ended) return
    s.ended = true
    s.unsubscribe()
    s.gate.close()
    s.cancelResize?.()
    s.cancelResize = null
    for (const t of [...s.tabs.values()])
      this.send(s, t, { kind: 'text', frame: { type: 'exit', code } })
    s.tabs.clear()
    s.screen.dispose()
    this.sessions.delete(s.id)
    this.ended.add(s.id)
    if (this.ended.size > ENDED_KEPT) this.ended.delete(this.ended.values().next().value ?? '')
    if (!s.stopping) s.spec.onExit?.(code)
  }
}
