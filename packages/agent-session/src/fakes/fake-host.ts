import {
  adapterCapabilities,
  adapterEligible,
  adapterFallbacks,
  type AgentAdapter,
} from '../contracts/agent-adapter'
import type { Registry } from '../contracts/registry'
import {
  HostRefused,
  SESSION_LIMITS,
  type Attachment,
  type HostInfo,
  type HostKind,
  type NudgeChange,
  type Replay,
  type Role,
  type SessionHost,
  type SessionStatus,
  type Started,
  type StartSpec,
  type TermSize,
} from '../contracts/session-host'
import type { HostTextFrame, TabDown } from '../contracts/tab-protocol'
import type { Workspace, WorkspaceStore } from '../contracts/workspace-store'
import type { Spawned } from '../kits/session-host.kit'
import { MemorySink } from '../kits/memory-sink'
import { fakeSpawn } from './fake-spawn'

// FakeHost (tests only): SessionHost@1 in memory. The "agent" echoes what it is typed; the harness
// says when it waits for input (`agentIdle`), moves the clock (`advance`) and reads what nudges
// reached it (`nudgesTyped`). It keeps the host core's rules: owner input only, the owner's size,
// bytes to viewers only while shared and not paused, nudges idle-gated, coalesced, one pending and
// held while the owner types, a replay of at most 4 MB, and no session byte in its log. It "spawns"
// the agent as a host would (the allow-list, a fresh token, the plan's own env) and keeps that for
// the kit; a sandbox needs the agent's own key, and `maxSessions` makes it busy.

export interface FakeHostOptions {
  readonly adapters: Registry<AgentAdapter>
  readonly store: WorkspaceStore
  readonly kind?: HostKind
  /** Live sessions at once; past it, start is refused `busy`. */
  readonly maxSessions?: number
}

interface Tab {
  readonly role: Role
  readonly sink: (f: TabDown) => void
}

interface Session {
  readonly info: HostInfo
  readonly sink: MemorySink
  readonly workspace: Workspace
  readonly tabs: Map<string, Tab>
  size: TermSize
  status: { shared: boolean; paused: boolean; nudges: boolean; ended: boolean }
  output: Uint8Array[]
  outputBytes: number
  idle: boolean
  lastOwnerInput: number
  pending: NudgeChange | null
  readonly typed: NudgeChange[]
  readonly spawned: Spawned
  disposed: boolean
}

/** A host call's throw becomes its promise's rejection, as a real (async) host's would. */
const settle = <T>(f: () => T): Promise<T> => {
  try {
    return Promise.resolve(f())
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new Error(String(e)))
  }
}

const enc = new TextEncoder()
const dec = new TextDecoder()
/** Room for one replacement character if the cut lands inside a character. */
const REPLAY_ROOM = SESSION_LIMITS.replayBytes - 4

export class FakeHost implements SessionHost {
  readonly implements = { contract: 'session-host', major: 1, minor: 0 } as const
  readonly kind: HostKind
  /** What the host logged: lifecycle only. */
  readonly logLines: string[] = []
  private readonly sessions = new Map<string, Session>()
  private now = 0
  private seq = 0

  constructor(private readonly o: FakeHostOptions) {
    this.kind = o.kind ?? 'local'
  }

  async start(spec: StartSpec): Promise<Started> {
    const adapter = this.o.adapters.get(spec.agent)
    if (!adapter) throw new HostRefused('unknown-agent')
    if (!adapterEligible(adapterCapabilities(adapter.descriptor)))
      throw new HostRefused('not-eligible')
    if (
      this.kind === 'sandbox' &&
      !adapter.descriptor.credentials.some((c) => c.kind === 'api-key-env')
    )
      throw new HostRefused('needs-key')
    const live = [...this.sessions.values()].filter((x) => !x.status.ended).length
    if (this.o.maxSessions !== undefined && live >= this.o.maxSessions)
      throw new HostRefused('busy')
    const id = `s-${++this.seq}`
    const base = `/fake-host/${id}`
    // The plan is pure data; the fake runs no process, but keeps what it would have spawned.
    const spawned = fakeSpawn(adapter, spec, base)
    const sink = new MemorySink(`${base}/workspace`)
    const workspace = await this.o.store.prepare(sink, spec.seed)
    const info: HostInfo = {
      kind: this.kind,
      label: this.kind === 'local' ? 'Fake host on this computer' : 'Fake host in a sandbox',
      remoteInput: this.kind === 'sandbox',
      notices: adapterFallbacks(adapter.descriptor).flatMap((f) =>
        f.surface === 'tab' && f.chip ? [{ key: f.fallback, text: f.chip }] : [],
      ),
    }
    this.sessions.set(id, {
      info,
      sink,
      workspace,
      tabs: new Map(),
      size: spec.size,
      status: { shared: false, paused: false, nudges: true, ended: false },
      output: [],
      outputBytes: 0,
      idle: false,
      lastOwnerInput: Number.NEGATIVE_INFINITY,
      pending: null,
      typed: [],
      spawned,
      disposed: false,
    })
    this.logLines.push(`session ${id} started`)
    return { sessionId: id, host: info }
  }

  attach(sessionId: string, role: Role, sink: (f: TabDown) => void): Promise<Attachment> {
    return settle(() => this.attachNow(sessionId, role, sink))
  }

  write(sessionId: string, attachmentId: string, bytes: Uint8Array): Promise<void> {
    return settle(() => this.writeNow(sessionId, attachmentId, bytes))
  }

  nudge(sessionId: string, change: NudgeChange): Promise<void> {
    return settle(() => this.nudgeNow(sessionId, change))
  }

  resize(sessionId: string, attachmentId: string, size: TermSize): Promise<void> {
    return settle(() => this.resizeNow(sessionId, attachmentId, size))
  }

  share(sessionId: string): Promise<SessionStatus> {
    return settle(() => this.shareNow(sessionId))
  }

  pause(sessionId: string): Promise<SessionStatus> {
    return settle(() => this.pauseNow(sessionId))
  }

  setNudges(sessionId: string, on: boolean): Promise<SessionStatus> {
    return settle(() => this.setNudgesNow(sessionId, on))
  }

  async stop(sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId)
    if (!s || s.status.ended) return
    s.status.ended = true
    s.pending = null
    for (const t of s.tabs.values()) t.sink({ kind: 'text', frame: { type: 'exit', code: 0 } })
    s.tabs.clear()
    await this.o.store.dispose(s.sink, s.workspace)
    s.disposed = true
    this.logLines.push(`session ${sessionId} stopped`)
  }

  replay(sessionId: string): Promise<Replay> {
    return settle(() => this.replayNow(sessionId))
  }

  // The harness's levers (not SessionHost@1).

  /** The agent finished its turn and waits for input. */
  agentIdle(sessionId: string): void {
    const s = this.sessions.get(sessionId)
    if (!s || s.status.ended) return
    s.idle = true
    this.deliver(s)
  }

  nudgesTyped(sessionId: string): readonly NudgeChange[] {
    return [...(this.sessions.get(sessionId)?.typed ?? [])]
  }

  advance(ms: number): void {
    this.now += ms
    for (const s of this.sessions.values()) this.deliver(s)
  }

  /** What the session's agent was spawned with. */
  spawned(sessionId: string): Spawned {
    const s = this.sessions.get(sessionId)
    if (!s) throw new HostRefused('no-session')
    return s.spawned
  }

  holdsWorkspace(sessionId: string): boolean {
    const s = this.sessions.get(sessionId)
    return !!s && !s.disposed
  }

  private attachNow(sessionId: string, role: Role, sink: (f: TabDown) => void): Attachment {
    const s = this.live(sessionId)
    const id = `a-${++this.seq}`
    const text = (frame: HostTextFrame) => sink({ kind: 'text', frame })
    text({ type: 'host', ...s.info })
    text({ type: 'mode', input: role === 'input' })
    text({ type: 'size', ...s.size, owner: role === 'input' })
    if (role === 'input' || this.viewersSee(s)) sink({ kind: 'bytes', bytes: this.screen(s) })
    s.tabs.set(id, { role, sink })
    this.logLines.push(`session ${sessionId} attach ${role}`)
    return { id, role, detach: () => void s.tabs.delete(id) }
  }

  private writeNow(sessionId: string, attachmentId: string, bytes: Uint8Array): void {
    const s = this.live(sessionId)
    const tab = s.tabs.get(attachmentId)
    if (!tab) throw new HostRefused('no-attachment')
    if (tab.role !== 'input') throw new HostRefused('view-input')
    s.lastOwnerInput = this.now
    s.idle = false
    this.emit(s, bytes)
  }

  private nudgeNow(sessionId: string, change: NudgeChange): void {
    const s = this.live(sessionId)
    if (!s.status.nudges) return
    const p = s.pending
    s.pending = p
      ? { messages: p.messages + change.messages, clicks: p.clicks + change.clicks }
      : change
    this.deliver(s)
  }

  private resizeNow(sessionId: string, attachmentId: string, size: TermSize): void {
    const s = this.live(sessionId)
    const tab = s.tabs.get(attachmentId)
    if (!tab) throw new HostRefused('no-attachment')
    if (tab.role !== 'input') throw new HostRefused('view-resize')
    s.size = size
    for (const t of s.tabs.values())
      t.sink({ kind: 'text', frame: { type: 'size', ...size, owner: t.role === 'input' } })
  }

  private shareNow(sessionId: string): SessionStatus {
    const s = this.live(sessionId)
    const wasSeen = this.viewersSee(s)
    s.status.shared = true
    s.status.paused = false
    if (!wasSeen) {
      const screen = this.screen(s)
      for (const t of s.tabs.values())
        if (t.role === 'view') t.sink({ kind: 'bytes', bytes: screen })
    }
    return { ...s.status }
  }

  private pauseNow(sessionId: string): SessionStatus {
    const s = this.live(sessionId)
    if (s.status.shared) s.status.paused = true
    return { ...s.status }
  }

  private setNudgesNow(sessionId: string, on: boolean): SessionStatus {
    const s = this.live(sessionId)
    s.status.nudges = on
    if (!on) s.pending = null
    return { ...s.status }
  }

  private replayNow(sessionId: string): Replay {
    const s = this.live(sessionId)
    return { serialized: dec.decode(this.screen(s)) }
  }

  private live(sessionId: string): Session {
    const s = this.sessions.get(sessionId)
    if (!s) throw new HostRefused('no-session')
    if (s.status.ended) throw new HostRefused('ended')
    return s
  }

  private viewersSee(s: Session): boolean {
    return s.status.shared && !s.status.paused
  }

  /** The agent's output: kept for the replay, sent to the owner, and to viewers while they may see it. */
  private emit(s: Session, bytes: Uint8Array): void {
    s.output.push(bytes)
    s.outputBytes += bytes.length
    while (s.outputBytes > REPLAY_ROOM && s.output.length > 1) {
      s.outputBytes -= s.output.shift()?.length ?? 0
    }
    for (const t of s.tabs.values())
      if (t.role === 'input' || this.viewersSee(s)) t.sink({ kind: 'bytes', bytes })
  }

  /** Everything kept, cut to the replay's limit from the front. */
  private screen(s: Session): Uint8Array {
    const all = new Uint8Array(s.outputBytes)
    let at = 0
    for (const c of s.output) {
      all.set(c, at)
      at += c.length
    }
    return all.length > REPLAY_ROOM ? all.subarray(all.length - REPLAY_ROOM) : all
  }

  /** Types the pending nudge when the agent is idle and the owner hasn't typed for a while. */
  private deliver(s: Session): void {
    if (!s.pending || !s.idle || !s.status.nudges || s.status.ended) return
    if (this.now - s.lastOwnerInput < SESSION_LIMITS.holdAfterTypingMs) return
    s.typed.push(s.pending)
    s.pending = null
    s.idle = false
    this.emit(s, enc.encode('\r\n'))
  }
}
