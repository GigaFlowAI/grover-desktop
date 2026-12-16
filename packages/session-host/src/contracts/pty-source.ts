import type { TermSize } from '@grover/agent-session'
import type { ProviderPty } from './sandbox-provider'

// PtySource: where the host core gets its PTY. Internal and unversioned (not a contract): only the
// two hosts inject one (LocalHost: node-pty; SandboxHost: node-pty in the box, or the provider's
// PTY beside the relay when the box can't run the host) and tests inject the fake. Nobody outside
// this package implements it, so it carries no `implements` and has no registry or kit.

export interface PtySpawn {
  readonly argv: readonly string[]
  /** The whole env: the source adds nothing. */
  readonly env: Readonly<Record<string, string>>
  readonly cwd: string
  readonly size: TermSize
}

/**
 * A running PTY: the same shape as a provider's, so a provider PTY is a source as it is. Output it
 * makes before its first `onData` subscriber is held and handed to that subscriber: no byte is lost
 * between spawn and subscribe. `pause` / `resume` are optional flow control: stop reading the
 * process's output (it then blocks on a full PTY) and start again; the core uses them when its
 * terminal falls behind, and drops output for a fresh screen when they are absent.
 */
export type PtyProcess = Omit<ProviderPty, 'reattach'> & {
  pause?(): void
  resume?(): void
}

export interface PtySource {
  spawn(spec: PtySpawn): Promise<PtyProcess>
}
