import {
  adapterCapabilities,
  adapterEligible,
  adapterFallbacks,
  HostRefused,
  type AgentAdapter,
  type Attachment,
  type HostInfo,
  type HostKind,
  type NudgeChange,
  type Registry,
  type Replay,
  type Role,
  type SessionHost,
  type SessionStatus,
  type Started,
  type StartSpec,
  type TabDown,
  type TermSize,
  type Workspace,
  type WorkspaceStore,
} from '@grover/agent-session'
import { fakeSpawn, MemorySink, type Spawned } from '@grover/agent-session/testing'
import type { PtyProcess, PtySource, PtySpawn } from '../contracts/pty-source'
import { HostCore } from '../core'
import { FakeClock } from './fake-clock'
import { FakePtySource } from './fake-pty-source'

// The thin test host (tests only): SessionHost@1 as the host core over the fake PTY source, so the
// SessionHost@1 kit runs against the core itself. Everything that is not the core is the fake's
// smallest version of a host's own part: the adapter checks, the workspace in memory, the spawn as
// `fakeSpawn` composes it, the clock the kit moves, and lifecycle-only log lines.

/** A placeholder nudge text, for tests only. */
export const testNudgeText = (c: NudgeChange): string => `[nudge ${c.messages} ${c.clicks}]`

const NUDGE_MARK = /\[nudge (\d+) (\d+)\]/g
const dec = new TextDecoder()

/** The fake PTY source, also keeping what was written to each PTY (the nudges typed). */
class RecordingSource implements PtySource {
  readonly fake = new FakePtySource()
  readonly records: { spawn: PtySpawn; written: string[] }[] = []

  async spawn(spec: PtySpawn): Promise<PtyProcess> {
    const pty = await this.fake.spawn(spec)
    const record = { spawn: spec, written: [] as string[] }
    this.records.push(record)
    return {
      onData: (l) => pty.onData(l),
      write: (bytes) => {
        record.written.push(dec.decode(bytes))
        pty.write(bytes)
      },
      resize: (size) => pty.resize(size),
      exited: pty.exited,
      kill: () => pty.kill(),
    }
  }
}

interface Held {
  readonly sink: MemorySink
  readonly workspace: Workspace
  readonly record: { spawn: PtySpawn; written: string[] }
  readonly files: Spawned['files']
  disposed: boolean
}

export interface CoreTestHostOptions {
  readonly adapters: Registry<AgentAdapter>
  readonly store: WorkspaceStore
  readonly kind?: HostKind
}

export class CoreTestHost implements SessionHost {
  readonly implements = { contract: 'session-host', major: 1, minor: 0 } as const
  readonly kind: HostKind
  readonly logLines: string[] = []
  readonly clock = new FakeClock()
  private readonly source = new RecordingSource()
  private readonly core = new HostCore({ source: this.source, clock: this.clock })
  private readonly held = new Map<string, Held>()
  private seq = 0

  constructor(private readonly o: CoreTestHostOptions) {
    this.kind = o.kind ?? 'local'
  }

  async start(spec: StartSpec): Promise<Started> {
    const adapter = this.o.adapters.get(spec.agent)
    if (!adapter) throw new HostRefused('unknown-agent')
    const caps = adapterCapabilities(adapter.descriptor)
    if (!adapterEligible(caps)) throw new HostRefused('not-eligible')
    if (
      this.kind === 'sandbox' &&
      !adapter.descriptor.credentials.some((c) => c.kind === 'api-key-env')
    )
      throw new HostRefused('needs-key')
    const id = `s-${++this.seq}`
    const base = `/core-host/${id}`
    const plan = fakeSpawn(adapter, spec, base)
    const sink = new MemorySink(`${base}/workspace`)
    const workspace = await this.o.store.prepare(sink, spec.seed)
    const info: HostInfo = {
      kind: this.kind,
      label: this.kind === 'local' ? 'Test host on this computer' : 'Test host in a sandbox',
      remoteInput: this.kind === 'sandbox',
      notices: adapterFallbacks(adapter.descriptor).flatMap((f) =>
        f.surface === 'tab' && f.chip ? [{ key: f.fallback, text: f.chip }] : [],
      ),
    }
    await this.core.open(id, {
      spawn: { argv: plan.argv, env: plan.env, cwd: `${base}/workspace`, size: spec.size },
      info,
      idle: caps.idle,
      nudgeInput: caps.nudgeInput,
      formatNudge: testNudgeText,
      onExit: () => void this.dispose(id),
    })
    const record = this.source.records.at(-1)
    if (!record) throw new Error('no spawn recorded')
    this.held.set(id, { sink, workspace, record, files: plan.files, disposed: false })
    this.logLines.push(`session ${id} started`)
    return { sessionId: id, host: info }
  }

  attach(sessionId: string, role: Role, sink: (f: TabDown) => void): Promise<Attachment> {
    this.logLines.push(`session ${sessionId} attach ${role}`)
    return this.core.attach(sessionId, role, sink)
  }

  write(sessionId: string, attachmentId: string, bytes: Uint8Array): Promise<void> {
    return this.core.write(sessionId, attachmentId, bytes)
  }

  nudge(sessionId: string, change: NudgeChange): Promise<void> {
    return this.core.nudge(sessionId, change)
  }

  resize(sessionId: string, attachmentId: string, size: TermSize): Promise<void> {
    return this.core.resize(sessionId, attachmentId, size)
  }

  share(sessionId: string): Promise<SessionStatus> {
    return this.core.share(sessionId)
  }

  pause(sessionId: string): Promise<SessionStatus> {
    return this.core.pause(sessionId)
  }

  setNudges(sessionId: string, on: boolean): Promise<SessionStatus> {
    return this.core.setNudges(sessionId, on)
  }

  async stop(sessionId: string): Promise<void> {
    await this.core.stop(sessionId)
    await this.dispose(sessionId)
  }

  replay(sessionId: string): Promise<Replay> {
    return this.core.replay(sessionId)
  }

  // The kit's levers (not SessionHost@1).

  agentIdle(sessionId: string): void {
    this.core.signalIdle(sessionId)
  }

  /** The nudges typed into the agent's PTY, read back from the placeholder text. */
  nudgesTyped(sessionId: string): readonly NudgeChange[] {
    const written = this.held.get(sessionId)?.record.written.join('') ?? ''
    return [...written.matchAll(NUDGE_MARK)].map((m) => ({
      messages: Number(m[1]),
      clicks: Number(m[2]),
    }))
  }

  advance(ms: number): void {
    this.clock.advance(ms)
  }

  /** What the PTY source was asked to spawn, and the files the plan wrote. */
  spawned(sessionId: string): Spawned {
    const h = this.held.get(sessionId)
    if (!h) throw new HostRefused('no-session')
    return { argv: h.record.spawn.argv, env: h.record.spawn.env, files: h.files }
  }

  holdsWorkspace(sessionId: string): boolean {
    const h = this.held.get(sessionId)
    return !!h && !h.disposed
  }

  private async dispose(sessionId: string): Promise<void> {
    const h = this.held.get(sessionId)
    if (!h || h.disposed) return
    h.disposed = true
    await this.o.store.dispose(h.sink, h.workspace)
    this.logLines.push(`session ${sessionId} stopped`)
  }
}
