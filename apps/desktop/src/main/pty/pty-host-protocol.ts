import type { PtySize } from '../../contracts/pty'

// What the main process and one PTY's own process (an Electron utilityProcess running node-pty)
// say to each other. One process holds exactly one PTY. Values cross by structured clone (bytes
// stay Uint8Array). No message carries a log line: the PTY's process writes nothing to a log, the
// console or stdio.
//
//   main ─▶ pty   open {file, args, env, cwd, size, signals} · write · resize · pause · resume · kill
//   pty  ─▶ main  opened {pid} · failed · data {bytes} · signal {name} · exit {code}

/** A signal the plan declared: a file in the config folder (absolute) whose touch reports `name`. */
export interface PtySignalFile {
  readonly name: string
  readonly file: string
}

export interface PtyOpen {
  /** The binary's absolute path. */
  readonly file: string
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly cwd: string
  readonly size: PtySize
  readonly signals: readonly PtySignalFile[]
}

export type MainToPty =
  | { readonly t: 'open'; readonly open: PtyOpen }
  | { readonly t: 'write'; readonly bytes: Uint8Array }
  | { readonly t: 'resize'; readonly size: PtySize }
  | { readonly t: 'pause' }
  | { readonly t: 'resume' }
  | { readonly t: 'kill' }

export type PtyToMain =
  | { readonly t: 'opened'; readonly pid: number }
  | { readonly t: 'failed' }
  | { readonly t: 'data'; readonly bytes: Uint8Array }
  | { readonly t: 'signal'; readonly name: string }
  | { readonly t: 'exit'; readonly code: number | null }

/** One end of the link: the utilityProcess's parentPort, its handle in main, or a test's fork. */
export interface PtyPort<In, Out> {
  post(message: Out): void
  /** Returns its unsubscribe. */
  onMessage(fn: (message: In) => void): () => void
}

export type PtyHostSide = PtyPort<MainToPty, PtyToMain>
export type PtyMainSide = PtyPort<PtyToMain, MainToPty>
