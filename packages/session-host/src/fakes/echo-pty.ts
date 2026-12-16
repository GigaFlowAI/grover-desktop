import type { TermSize } from '@grover/agent-session'
import type { PtyExit, ProviderPty } from '../contracts/sandbox-provider'

/** A PTY whose process echoes what it is typed (tests only): the fake PTY source's and the fake provider's. */
export class EchoPty implements ProviderPty {
  readonly sizes: TermSize[] = []
  readonly exited: Promise<PtyExit>
  private readonly listeners = new Set<(bytes: Uint8Array) => void>()
  /** Output before the first subscriber, handed to it (a PtySource loses no byte). */
  private early: Uint8Array[] | null = []
  private end!: (how: PtyExit) => void
  private done = false

  constructor(size: TermSize) {
    this.sizes.push(size)
    this.exited = new Promise((resolve) => {
      this.end = resolve
    })
  }

  onData(listener: (bytes: Uint8Array) => void): () => void {
    this.listeners.add(listener)
    const early = this.early
    this.early = null
    for (const bytes of early ?? []) listener(bytes)
    return () => void this.listeners.delete(listener)
  }

  write(bytes: Uint8Array): void {
    if (this.done) return
    if (this.early) this.early.push(new Uint8Array(bytes))
    for (const l of this.listeners) l(new Uint8Array(bytes))
  }

  resize(size: TermSize): void {
    this.sizes.push(size)
  }

  kill(): Promise<void> {
    this.finish({ how: 'exit', code: 0 })
    return Promise.resolve()
  }

  /** The provider lost the process (a pause that kept no memory). */
  lose(): void {
    this.finish({ how: 'lost' })
  }

  get alive(): boolean {
    return !this.done
  }

  private finish(how: PtyExit): void {
    if (this.done) return
    this.done = true
    this.listeners.clear()
    this.end(how)
  }
}
