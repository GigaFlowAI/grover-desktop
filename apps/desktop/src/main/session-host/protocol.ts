import type {
  AdapterCapabilities,
  HostInfo,
  HostRefusal,
  NudgeChange,
  Replay,
  Role,
  SessionStatus,
  TabDown,
  TermSize,
} from '@grover/agent-session'
import type { PtySpawn } from '@grover/session-host'

// what the main process and one session's host process (an
// Electron utilityProcess running the host core over node-pty) say to each other. One host process
// holds exactly one session. Main sends numbered calls; the host answers each once, in order, and
// pushes an attachment's frames and the agent's exit between answers. Everything the core sends a
// tab before it answers a call (the host, mode and size frames of an attach, a resize's size
// frame, a stop's exit frame) reaches main before that answer, so main hands it on first.
//
//   main ─▶ host   call {rid, call: open | attach | detach | write | resize | nudge | share |
//                               pause | setNudges | stop | replay | lever}
//   host ─▶ main   reply {rid, ok, value | code}    frame {attachment, frame}    exit {code}
//
// Values cross by structured clone (bytes stay Uint8Array). No message carries a log line: the
// host process writes nothing to a log, the console or stdio.

/** What the host process needs to run the session: the agent's whole spawn, and its idle signal. */
export interface HostOpen {
  readonly spawn: PtySpawn
  readonly info: HostInfo
  readonly idle: AdapterCapabilities['idle']
  readonly nudgeInput: AdapterCapabilities['nudgeInput']
  /** The file the adapter's idle hook (or notify program) touches; null when it has none. */
  readonly idleFile: string | null
}

/** The kit's levers (tests only): a host process started without them refuses every one. */
export type Lever =
  | { readonly lever: 'idle' }
  | { readonly lever: 'advance'; readonly ms: number }
  | { readonly lever: 'written' }

export type HostCall =
  | { readonly op: 'open'; readonly open: HostOpen }
  | { readonly op: 'attach'; readonly role: Role }
  | { readonly op: 'detach'; readonly attachment: string }
  | { readonly op: 'write'; readonly attachment: string; readonly bytes: Uint8Array }
  | { readonly op: 'resize'; readonly attachment: string; readonly size: TermSize }
  | { readonly op: 'nudge'; readonly change: NudgeChange }
  | { readonly op: 'share' }
  | { readonly op: 'pause' }
  | { readonly op: 'setNudges'; readonly on: boolean }
  | { readonly op: 'stop' }
  | { readonly op: 'replay' }
  | ({ readonly op: 'lever' } & Lever)

/** What each call answers with. */
export interface HostAnswers {
  /** The agent's pid (it leads its PTY's process group), when the source knows it. */
  open: { readonly pid: number | null }
  attach: { readonly id: string }
  detach: null
  write: null
  resize: null
  nudge: null
  share: SessionStatus
  pause: SessionStatus
  setNudges: SessionStatus
  stop: null
  replay: Replay
  lever: string | null
}

export type HostOp = HostCall['op']

/** A refusal the core made (`HostRefused`), or `failed` for anything else (no message crosses). */
export type HostFailure = HostRefusal | 'failed'

export type MainToHost = { readonly t: 'call'; readonly rid: number; readonly call: HostCall }

export type HostToMain =
  | { readonly t: 'reply'; readonly rid: number; readonly ok: true; readonly value: unknown }
  | { readonly t: 'reply'; readonly rid: number; readonly ok: false; readonly code: HostFailure }
  | { readonly t: 'frame'; readonly attachment: string; readonly frame: TabDown }
  | { readonly t: 'exit'; readonly code: number | null }

/** One end of the link: the utilityProcess's parentPort, its handle in main, or a test's fork. */
export interface Port<In, Out> {
  post(message: Out): void
  /** Returns its unsubscribe. */
  onMessage(fn: (message: In) => void): () => void
}

export type HostSide = Port<MainToHost, HostToMain>
export type MainSide = Port<HostToMain, MainToHost>

const HOST_REFUSALS: readonly HostRefusal[] = [
  'no-session',
  'ended',
  'no-attachment',
  'view-input',
  'view-resize',
  'unknown-agent',
  'not-eligible',
  'busy',
  'needs-key',
]

/** The code a failure crosses the link with: a known refusal as it is, anything else `failed`. */
export function failureCode(code: unknown): HostFailure {
  return HOST_REFUSALS.includes(code as HostRefusal) ? (code as HostRefusal) : 'failed'
}
