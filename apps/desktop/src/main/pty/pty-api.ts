import type {
  PtyData,
  PtyExit,
  PtyListed,
  PtyProbe,
  PtySignal,
  PtySize,
  PtySpawned,
} from '../../contracts/pty'
import type { IpcError } from '../../contracts/ipc'
import type { PtyFolder } from './pty-folders'
import type { PtyOpen } from './pty-host-protocol'
import type { PtyHandle } from './pty-process'

// What the main process's `pty@1` answers, before the bridge's zod and frame check
// (`pty-bridge.ts` is the one real one; `pty-unsupported.ts` is a shell without PTYs).

export type SignedOutReason = 'signed_out' | 'unauthorized'

export interface PtyBridge {
  probe(binary: string): Promise<PtyProbe | IpcError>
  spawn(grant: string, size: PtySize): Promise<PtySpawned | IpcError>
  attach(ptyId: string): Promise<{ tail: Uint8Array } | IpcError>
  write(ptyId: string, bytes: Uint8Array): Promise<null | IpcError>
  resize(ptyId: string, size: PtySize): Promise<null | IpcError>
  /** appends chat lines to the PTY's `chat.md` in its config folder. */
  chat(ptyId: string, text: string): Promise<null | IpcError>
  kill(ptyId: string): Promise<null | IpcError>
  list(): Promise<PtyListed[] | IpcError>
  ack(ptyId: string, bytes: number): Promise<null | IpcError>
  /** The page's account: another one, or a sign-out, kills every PTY of the previous one. */
  account(account: string | null, reason?: SignedOutReason): Promise<null | IpcError>
  onData(fn: (d: PtyData) => void): () => void
  onExit(fn: (e: PtyExit) => void): () => void
  onSignal(fn: (s: PtySignal) => void): () => void
  /** The page went: its attachments are dropped and reading resumes; the PTYs run on. */
  dropPage(): void
  /** The app quits: every PTY's group is killed, its leftovers cleared, its folder removed, at once. */
  killAll(deadlineMs?: number): Promise<void>
  /** The PTYs running now (every account's), for the launch sweep and the quit. */
  liveIds(): readonly string[]
  /**
   * For `folder.read`: the `canvas/` folder of the bound account's newest live PTY for an agent
   * session, in its kept folder in the Grover home, absolute; null for none (ended, another
   * account's, no account bound, or a workspace that isn't kept).
   */
  canvasOf(session: string): string | null
}

/** One running PTY, as the bridge keeps it. */
export interface PtyLive {
  readonly id: string
  readonly owner: string
  readonly session: string
  /** How it was opened: its cwd, binary and env (what its leftovers are read from). */
  readonly open: PtyOpen
  readonly folder: PtyFolder
  readonly handle: PtyHandle
  size: PtySize
  /** The raw tail, oldest first, at most `tailMax` bytes in all. */
  tail: Uint8Array[]
  tailBytes: number
  /** The page is attached; bytes sent and not yet acked. */
  attached: boolean
  unacked: number
  paused: boolean
  ended: boolean
}
