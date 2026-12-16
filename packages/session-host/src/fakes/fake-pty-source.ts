import type { TermSize } from '@grover/agent-session'
import type { PtyProcess, PtySource, PtySpawn } from '../contracts/pty-source'
import { EchoPty } from './echo-pty'

// The fake PTY source (tests only): what the host core's specs inject in place of node-pty or a
// provider's PTY. Each spawn is an echoing process; the source remembers each spawn and each size.
export class FakePtySource implements PtySource {
  readonly spawned: PtySpawn[] = []
  private readonly ptys: EchoPty[] = []

  spawn(spec: PtySpawn): Promise<PtyProcess> {
    this.spawned.push(spec)
    const pty = new EchoPty(spec.size)
    this.ptys.push(pty)
    return Promise.resolve(pty)
  }

  /** Every size each PTY was given, in order. */
  sizes(): readonly TermSize[] {
    return this.ptys.flatMap((p) => p.sizes)
  }
}
