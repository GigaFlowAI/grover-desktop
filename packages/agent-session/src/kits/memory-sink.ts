import type { FileSink } from '../contracts/workspace-store'

/** A `FileSink` in memory that a kit can look into (the contract's sink has no read). */
export class MemorySink implements FileSink {
  private readonly held = new Map<string, { bytes: Uint8Array; mode: number }>()
  constructor(readonly root: string = '/sessions/s-kit/workspace') {}

  write(path: string, bytes: Uint8Array, mode = 0o600): Promise<void> {
    this.held.set(path, { bytes: new Uint8Array(bytes), mode })
    return Promise.resolve()
  }

  remove(path: string): Promise<void> {
    this.held.delete(path)
    return Promise.resolve()
  }

  clear(): Promise<void> {
    this.held.clear()
    return Promise.resolve()
  }

  /** What the sink holds, path → bytes as text. */
  contents(): Record<string, string> {
    const dec = new TextDecoder()
    return Object.fromEntries([...this.held].map(([p, f]) => [p, dec.decode(f.bytes)]))
  }
}
