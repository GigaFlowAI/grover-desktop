// the offline page's retry rhythm: 2, 4, 8 … 60 s, again on
// `online`, and at once on Try again.

export const RETRY_FIRST_MS = 2000
export const RETRY_MAX_MS = 60_000
export const ERR_ABORTED = -3

/** The wait before retry number `attempt` (0 first): 2, 4, 8, 16, 32, 60, 60 … seconds. */
export const retryDelay = (attempt: number): number =>
  Math.min(RETRY_FIRST_MS * 2 ** Math.max(0, attempt), RETRY_MAX_MS)

export interface LoadFailure {
  readonly isMainFrame: boolean
  readonly errorCode: number
  readonly url: string
}

/** a main-frame failure that is not a cancelled load, and not the offline page itself. */
export const showsOffline = (f: LoadFailure, offlineUrl: string): boolean =>
  f.isMainFrame && f.errorCode !== ERR_ABORTED && f.errorCode < 0 && f.url !== offlineUrl

export interface RetryTimers {
  schedule(ms: number, fn: () => void): () => void
}

export interface Retrier {
  /** The page failed: wait, then retry (the wait grows each time). */
  failed(): void
  /** The page loaded: forget the backoff. */
  succeeded(): void
  /** Try again, or `online`: retry now and restart the wait from this attempt. */
  now(): void
  stop(): void
}

export function createRetrier(retry: () => void, timers: RetryTimers): Retrier {
  let attempt = 0
  let cancel: (() => void) | null = null
  const clear = (): void => {
    cancel?.()
    cancel = null
  }
  return {
    failed() {
      clear()
      const wait = retryDelay(attempt++)
      cancel = timers.schedule(wait, () => {
        cancel = null
        retry()
      })
    },
    succeeded() {
      clear()
      attempt = 0
    },
    now() {
      clear()
      retry()
    },
    stop: clear,
  }
}
