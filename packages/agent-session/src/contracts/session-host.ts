import type { Implements } from './implements'
import type { HostFrame, HostKind, TabDown } from './tab-protocol'
import type { WorkspaceSeed } from './workspace-store'

// SessionHost@1: the only interface the tab, the relay and the bridge use. Hosts are a closed pair,
// `local` (the person's Mac) and `sandbox` (a Grover sandbox over any SandboxProvider@1), so there
// is no host registry; both run the same host core. Everything host-specific the UI shows is data:
// the `host` frame's label, `remoteInput` and notices. Secrets never travel in a call: each host
// gets the session token and the agent's credentials itself.

export type { HostKind } from './tab-protocol'

/** What the `host` frame says: kind, label, `remoteInput`, notices. */
export type HostInfo = Omit<HostFrame, 'type'>

/** `input`: the owner (keys, paste, resize). `view`: everyone else; their input and resize are refused. */
export type Role = 'input' | 'view'

export interface TermSize {
  readonly cols: number
  readonly rows: number
}

/** The limits every host keeps. */
export const SESSION_LIMITS = {
  /** A replay (serialized screen and scrollback) is at most this many bytes. */
  replayBytes: 4 * 1024 * 1024,
  /** Scrollback the host core keeps. */
  scrollbackLines: 50_000,
  /** A nudge is held this long after the owner last typed. */
  holdAfterTypingMs: 5_000,
} as const

export interface StartSpec {
  /** A registered adapter's id, as the person picked it (never a literal in caller code). */
  readonly agent: string
  readonly chat: { readonly id: string; readonly name: string }
  /** What the workspace store lays out; always a file list. */
  readonly seed: WorkspaceSeed
  readonly size: TermSize
  readonly mcpUrl: string
  /** P1 and P2, filled by the caller. */
  readonly prompts: { readonly instructions: string; readonly firstTurn: string }
}

export interface Started {
  readonly sessionId: string
  readonly host: HostInfo
}

/** Counts only, never message text (the agent reads messages through its tools). */
export interface NudgeChange {
  readonly messages: number
  readonly clicks: number
}

export interface SessionStatus {
  readonly shared: boolean
  readonly paused: boolean
  readonly nudges: boolean
  readonly ended: boolean
}

/** One tab's (or the relay's) connection to a session. */
export interface Attachment {
  readonly id: string
  readonly role: Role
  detach(): void
}

/** What a late joiner is sent first: the serialized screen and scrollback, ≤ `replayBytes`. */
export interface Replay {
  readonly serialized: string
}

export type HostRefusal =
  | 'no-session'
  | 'ended'
  | 'no-attachment'
  | 'view-input'
  | 'view-resize'
  | 'unknown-agent'
  /** The agent can't reach Grover's MCP. */
  | 'not-eligible'
  /** At the host's (or its provider's) limit of sessions; Start says to try again. */
  | 'busy'
  /** A sandbox needs the agent's own key (`api-key-env`), and the agent or the person has none. */
  | 'needs-key'

export class HostRefused extends Error {
  constructor(
    readonly code: HostRefusal,
    message: string = code,
  ) {
    super(message)
    this.name = 'HostRefused'
  }
}

export interface SessionHost {
  readonly implements: Implements<'session-host'>
  readonly kind: HostKind
  /**
   * Lays out the workspace, launches the agent. Refused: `unknown-agent`, `not-eligible` (can't
   * reach Grover), `needs-key` (a sandbox without the agent's key), `busy` (at the limit).
   */
  start(spec: StartSpec): Promise<Started>
  /** Frames go to `sink`: `host` first, then `mode`, `size`, the screen as bytes, then live bytes. */
  attach(sessionId: string, role: Role, sink: (frame: TabDown) => void): Promise<Attachment>
  /** Keys from an attachment; `view-input` for a viewer. */
  write(sessionId: string, attachmentId: string, bytes: Uint8Array): Promise<void>
  /** Counts in; the host core types the nudge once the agent is idle, coalesced, one pending, held while the owner types. */
  nudge(sessionId: string, change: NudgeChange): Promise<void>
  /** The owner's size wins; `view-resize` for a viewer. */
  resize(sessionId: string, attachmentId: string, size: TermSize): Promise<void>
  /** Shares with the chat, or resumes a paused share: viewers get bytes again, from a fresh screen. */
  share(sessionId: string): Promise<SessionStatus>
  /** Stops bytes to viewers. */
  pause(sessionId: string): Promise<SessionStatus>
  /** The owner's nudges toggle. */
  setNudges(sessionId: string, on: boolean): Promise<SessionStatus>
  /** Ends the agent and disposes the workspace. Stopping an ended session is not an error. */
  stop(sessionId: string): Promise<void>
  replay(sessionId: string): Promise<Replay>
}
