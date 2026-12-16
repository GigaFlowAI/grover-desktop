import { realTimers, type Timers } from '../capture/frames'

// a changed manifest goes up whole, at most once a second;
// the last change wins (the frame is built when it is sent, not when the change was seen).

/** the most often a changed manifest is sent. */
export const MANIFEST_MIN_MS = 1000

export interface ManifestSender {
  /** Something in the manifest may have changed: send it (now, or when the second is up). */
  changed(): void
  stop(): void
}

export function createManifestSender(d: {
  readonly send: () => void
  readonly timers?: Timers
  readonly now?: () => number
}): ManifestSender {
  const timers = d.timers ?? realTimers
  const now = d.now ?? Date.now
  let timer: unknown = null
  let lastAt = Number.NEGATIVE_INFINITY
  const fire = (): void => {
    timer = null
    lastAt = now()
    d.send()
  }
  return {
    changed() {
      if (timer) return
      timer = timers.setTimeout(fire, Math.max(0, lastAt + MANIFEST_MIN_MS - now()))
    },
    stop() {
      if (timer) timers.clearTimeout(timer)
      timer = null
    },
  }
}
