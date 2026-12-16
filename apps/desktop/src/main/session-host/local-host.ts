import { randomUUID } from 'node:crypto'
import { existsSync, rmSync } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  adapterCapabilities,
  adapterEligible,
  adapterFallbacks,
  HostRefused,
  hostNoticeSchema,
  SESSION_TOKEN_ENV,
  type AgentAdapter,
  type Attachment,
  type HostInfo,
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
import { DirSink, randomToken } from './dir-sink'
import { agentEnv, type BaseEnv } from './env'
import { HostLink } from './host-link'
import { killGroup, signalGroup } from './process-group'
import type { Lever, MainSide } from './protocol'

// LocalHost, SessionHost@1 on the person's
// Mac. Each session runs in its own host process (an Electron utilityProcess, `HostLauncher`),
// which runs the host core over node-pty; this side, in main, owns everything around it: the
// adapter's checks and plan, the session's folder (workspace and config), the agent's env, and the
// link to the process. Tabs on this Mac attach over IPC (the bridge, `session-bridge.ts`); the
// relay path arrives with sharing. A session survives its tab closing (a detach) and ends on
// `stop`, the agent's exit, its host process dying, or the app quitting (`stopAll`).
//
//   start ─▶ adapter checks ─▶ folder: workspace (the store) + config (the plan's files) ─▶ env
//         ─▶ launcher.launch ─▶ host process: open {spawn, info, idle} ─▶ HostCore + node-pty
//   attach/write/resize/… ─▶ numbered call ─▶ reply      frames ─▶ the attachment's sink
//   stop ─▶ call stop ─▶ kill the process and the agent's process group ─▶ dispose, remove folder
//   quit ─▶ stopAll: the same for every session, forced past STOP_ALL_MS (inside the app's quit wait)
//
// Logs carry the session id and the event only: never a byte, a prompt, a chat name or the token.

/** What "runs on:" says for this host (people-facing). */
export const LOCAL_LABEL = 'your Mac'

/** Sessions at once on this Mac; one more is refused `busy`. */
export const MAX_LOCAL_SESSIONS = 4

/** How long `stopAll` takes at most: inside the app's quit wait (shell/boot.ts QUIT_WAIT_MS). */
export const STOP_ALL_MS = 1_500

/** One session's host process, as the launcher started it. */
export interface LaunchedHost {
  readonly port: MainSide
  /** Ends the process (it is never reused). */
  kill(): void
  /** Settles when the process is gone, however it went. */
  readonly exited: Promise<void>
}

export interface HostLauncher {
  launch(sessionId: string): LaunchedHost
}

export type LocalHostLog = (event: string, fields?: Readonly<Record<string, string>>) => void

export interface LocalHostOptions {
  readonly adapters: Registry<AgentAdapter>
  /** The workspace store; none registered yet means no session can start (`not-eligible`). */
  readonly store: WorkspaceStore | null
  readonly launcher: HostLauncher
  /** Where session folders go: `<dir>/<session>/workspace` and `<dir>/<session>/config`. */
  readonly dir: string
  /** The desktop's own environment, read for the allow-list and credentials only. */
  readonly env?: BaseEnv
  /**
   * The session token for the agent's env. Absent, each session gets a random one that opens
   * nothing.
   */
  readonly token?: (sessionId: string) => Promise<string>
  readonly log?: LocalHostLog
  /** A session ended without `stop`: its agent exited or its host process died. */
  readonly onEnded?: (sessionId: string) => void
}

interface Live {
  readonly id: string
  readonly proc: LaunchedHost
  readonly link: HostLink
  readonly folder: string
  readonly sink: DirSink
  readonly workspace: Workspace
  readonly store: WorkspaceStore
  /** The agent's pid, which leads its process group (null until open answers). */
  agentPid: number | null
  ended: boolean
  finishing: Promise<void> | null
}

/** Ended session ids remembered, so a late call hears `ended` rather than `no-session`. */
const ENDED_KEPT = 1_000

const enc = new TextEncoder()
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms).unref())

export class LocalHost implements SessionHost {
  readonly implements = { contract: 'session-host', major: 1, minor: 0 } as const
  readonly kind = 'local' as const
  private readonly live = new Map<string, Live>()
  private readonly ended = new Set<string>()
  private starting = 0

  constructor(private readonly o: LocalHostOptions) {}

  async start(spec: StartSpec): Promise<Started> {
    const adapter = this.o.adapters.get(spec.agent)
    if (!adapter) throw new HostRefused('unknown-agent')
    const caps = adapterCapabilities(adapter.descriptor)
    if (!adapterEligible(caps)) throw new HostRefused('not-eligible')
    const store = this.o.store
    if (!store) throw new HostRefused('not-eligible', 'no workspace store is registered')
    if (this.live.size + this.starting >= MAX_LOCAL_SESSIONS) throw new HostRefused('busy')
    // Counted from here until its session is live (then `live` counts it).
    this.starting++
    let counted = true
    const live = (): void => {
      if (counted) this.starting--
      counted = false
    }
    try {
      return await this.startNow(spec, adapter, store, live)
    } finally {
      live()
    }
  }

  private async startNow(
    spec: StartSpec,
    adapter: AgentAdapter,
    store: WorkspaceStore,
    counted: () => void,
  ): Promise<Started> {
    const caps = adapterCapabilities(adapter.descriptor)
    const id = randomUUID()
    const folder = join(this.o.dir, id)
    const workspaceDir = join(folder, 'workspace')
    const configDir = join(folder, 'config')
    const idleFile = join(configDir, 'idle')
    let proc: LaunchedHost | null = null
    try {
      await mkdir(workspaceDir, { recursive: true, mode: 0o700 })
      await mkdir(configDir, { recursive: true, mode: 0o700 })
      const sink = new DirSink(workspaceDir)
      const workspace = await store.prepare(sink, spec.seed)
      const plan = adapter.launch({
        workspaceDir,
        configDir,
        idleFile,
        chat: spec.chat,
        mcpUrl: spec.mcpUrl,
        tokenEnv: SESSION_TOKEN_ENV,
        instructions: spec.prompts.instructions,
        firstTurn: spec.prompts.firstTurn,
      })
      const config = new DirSink(configDir)
      for (const f of plan.files)
        await (f.root === 'config' ? config : sink).write(f.path, enc.encode(f.text), f.mode)
      const token = await (this.o.token ?? randomToken)(id)
      const env = agentEnv(adapter.descriptor, plan, this.o.env ?? process.env, token)
      const info: HostInfo = {
        kind: 'local',
        label: LOCAL_LABEL,
        remoteInput: false,
        // Only chips the host frame takes (its notice bounds): a bad one is left out, not sent.
        notices: adapterFallbacks(adapter.descriptor).flatMap((f) => {
          const chip = { key: f.fallback, text: f.chip ?? '' }
          return f.surface === 'tab' && hostNoticeSchema.safeParse(chip).success ? [chip] : []
        }),
      }
      proc = this.o.launcher.launch(id)
      const s = this.link(id, proc, { folder, sink, workspace, store })
      counted()
      const opened = await s.link.call({
        op: 'open',
        open: {
          spawn: { argv: plan.argv, env, cwd: workspaceDir, size: spec.size },
          info,
          idle: caps.idle,
          nudgeInput: caps.nudgeInput,
          idleFile: caps.idle.signal === 'output-quiet' ? null : idleFile,
        },
      })
      s.agentPid = opened.pid
      this.log('ags_local_started', { session: id })
      return { sessionId: id, host: info }
    } catch (e) {
      const s = this.live.get(id)
      if (s) await this.finish(s)
      else {
        proc?.kill()
        await rm(folder, { recursive: true, force: true })
      }
      this.log('ags_local_start_failed', { session: id })
      if (e instanceof HostRefused) throw e
      throw new Error('the session could not start')
    }
  }

  async attach(sessionId: string, role: Role, sink: (f: TabDown) => void): Promise<Attachment> {
    const s = this.need(sessionId)
    const id = await s.link.attach(role, sink)
    return {
      id,
      role,
      detach: () => {
        if (!s.link.detach(id) || s.ended) return
        void s.link.call({ op: 'detach', attachment: id }).catch(() => undefined)
      },
    }
  }

  async write(sessionId: string, attachmentId: string, bytes: Uint8Array): Promise<void> {
    await this.need(sessionId).link.call({ op: 'write', attachment: attachmentId, bytes })
  }

  async nudge(sessionId: string, change: NudgeChange): Promise<void> {
    await this.need(sessionId).link.call({ op: 'nudge', change })
  }

  async resize(sessionId: string, attachmentId: string, size: TermSize): Promise<void> {
    await this.need(sessionId).link.call({ op: 'resize', attachment: attachmentId, size })
  }

  async share(sessionId: string): Promise<SessionStatus> {
    return this.need(sessionId).link.call({ op: 'share' })
  }

  async pause(sessionId: string): Promise<SessionStatus> {
    return this.need(sessionId).link.call({ op: 'pause' })
  }

  async setNudges(sessionId: string, on: boolean): Promise<SessionStatus> {
    return this.need(sessionId).link.call({ op: 'setNudges', on })
  }

  /** Ends the agent, the host process and the workspace. Stopping an ended session is no error. */
  async stop(sessionId: string): Promise<void> {
    const s = this.live.get(sessionId)
    if (!s) return
    await s.link.call({ op: 'stop' }).catch(() => undefined)
    await this.finish(s)
    this.log('ags_local_stopped', { session: sessionId })
  }

  async replay(sessionId: string): Promise<Replay> {
    return this.need(sessionId).link.call({ op: 'replay' })
  }

  // Not SessionHost@1: the launch sweep, app quit and the kit's levers.

  /** The sessions running on this Mac now. */
  liveIds(): readonly string[] {
    return [...this.live.keys()]
  }

  /**
   * The app is quitting, or its account changed: every session ends, within `deadlineMs`.
   * Each agent is asked to stop for half of it; then every host process and agent process group
   * is killed outright and the folders removed.
   */
  async stopAll(deadlineMs: number = STOP_ALL_MS): Promise<void> {
    const all = [...this.live.values()]
    const asked = Promise.all(all.map((s) => s.link.call({ op: 'stop' }).catch(() => undefined)))
    await Promise.race([asked, sleep(deadlineMs / 2)])
    await Promise.race([Promise.all(all.map((s) => this.finish(s, true))), sleep(deadlineMs / 2)])
    for (const s of all) this.log('ags_local_stopped', { session: s.id })
  }

  /** The kit's levers (tests only): a host process started without them refuses each. */
  lever(sessionId: string, lever: Lever): Promise<string | null> {
    return this.need(sessionId).link.call({ op: 'lever', ...lever })
  }

  /** Whether the session's folder is still on disk (the kit's `holdsWorkspace`). */
  holdsFolder(sessionId: string): boolean {
    return existsSync(join(this.o.dir, sessionId))
  }

  private need(sessionId: string): Live {
    const s = this.live.get(sessionId)
    if (s && !s.ended) return s
    if (s || this.ended.has(sessionId)) throw new HostRefused('ended')
    throw new HostRefused('no-session')
  }

  private link(
    id: string,
    proc: LaunchedHost,
    parts: Pick<Live, 'folder' | 'sink' | 'workspace' | 'store'>,
  ): Live {
    const s: Live = {
      id,
      proc,
      // The agent ended by itself; its tabs already have their exit frame.
      link: new HostLink(proc.port, () => {
        if (this.endedBy(s)) this.log('ags_local_agent_exited', { session: s.id })
      }),
      ...parts,
      agentPid: null,
      ended: false,
      finishing: null,
    }
    this.live.set(id, s)
    // The process went (a crash, or killed): the session ends with it.
    void proc.exited.then(() => {
      if (s.ended) return
      s.link.exitTabs(null)
      if (this.endedBy(s)) this.log('ags_local_host_gone', { session: s.id })
    })
    return s
  }

  /** The session ended without `stop`; false when it had already ended. */
  private endedBy(s: Live): boolean {
    if (s.ended) return false
    void this.finish(s).then(() => this.o.onEnded?.(s.id))
    return true
  }

  /**
   * The session is over: every waiting call answered, the host process killed, the agent's process
   * group signalled (the host's own stop already ended it; this catches a crash), the folder gone.
   * `force` (quit): SIGKILL at once and the folder removed before anything is awaited.
   */
  private finish(s: Live, force = false): Promise<void> {
    if (force && s.agentPid !== null) signalGroup(s.agentPid, 'SIGKILL')
    if (force) rmSync(s.folder, { recursive: true, force: true })
    s.finishing ??= (async () => {
      s.ended = true
      this.live.delete(s.id)
      this.ended.add(s.id)
      if (this.ended.size > ENDED_KEPT) this.ended.delete(this.ended.values().next().value ?? '')
      s.link.close()
      s.proc.kill()
      if (s.agentPid !== null) killGroup(s.agentPid, force)
      try {
        await s.store.dispose(s.sink, s.workspace)
      } finally {
        await rm(s.folder, { recursive: true, force: true })
      }
    })()
    return s.finishing
  }

  private log(event: string, fields?: Readonly<Record<string, string>>): void {
    try {
      this.o.log?.(event, fields)
    } catch {
      // a failing logger never changes a session
    }
  }
}
