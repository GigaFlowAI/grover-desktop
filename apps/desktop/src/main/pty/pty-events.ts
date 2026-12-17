import type { PtyData, PtyExit, PtySignal } from '../../contracts/pty'

// The bridge's listeners for `pty@1`'s events (data, exit, signal) and its logger: one listener's
// or the logger's failure never stops the others or changes a PTY.

export type PtyLog = (event: string, fields?: Readonly<Record<string, string | number>>) => void

/** A logger that never throws. */
export const safeLog =
  (log: PtyLog | undefined): PtyLog =>
  (event, fields) => {
    try {
      log?.(event, fields)
    } catch {
      // a failing logger never changes a PTY
    }
  }

/** One event's listeners. */
export class Listeners<T> {
  private readonly fns = new Set<(v: T) => void>()

  /** Adds `fn`; answers its removal. */
  on(fn: (v: T) => void): () => void {
    this.fns.add(fn)
    return () => void this.fns.delete(fn)
  }

  emit(v: T): void {
    for (const fn of this.fns) {
      try {
        fn(v)
      } catch {
        // one listener's failure never stops the others
      }
    }
  }
}

/** The bridge's three event streams. */
export const ptyEvents = () => ({
  data: new Listeners<PtyData>(),
  exit: new Listeners<PtyExit>(),
  signal: new Listeners<PtySignal>(),
})
