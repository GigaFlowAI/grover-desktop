import { createHash } from 'node:crypto'
import type { TabId } from '../../contracts/bridge'
import { DEVICE_LIMITS, type FramesNotification } from '../../contracts/device'
import type { TabsPort } from '../../contracts/tabs'
import type { Log } from '../compose'

// frames go up only while the API asks for them
// (`grover/frames { tab, fps }`; `fps` 0 stops). With nobody watching nothing is captured: no timer
// runs. A frame is a JPEG at quality 60, at most 1280 px wide and 200 KB; at most 2 a second while
// a step runs on that tab and 1 while it is idle; a frame the same as the last is skipped.

export const FRAME_SHOT = {
  quality: DEVICE_LIMITS.frameQuality,
  maxWidth: DEVICE_LIMITS.frameMaxWidth,
  maxBytes: DEVICE_LIMITS.frameJpegMaxBytes,
} as const

/** A frame is not queued behind this many unsent bytes: the socket is slower than the page. */
export const FRAME_BACKLOG_MAX = 1_000_000

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}
export const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
}

export interface FramesDeps {
  readonly tabs: TabsPort
  readonly log: Log
  readonly timers?: Timers
  /** Called with each frame to send up; return false when the socket cannot take it now. */
  readonly send: (frame: { tab: TabId; seq: number; jpeg: string }) => boolean
  /** True while a step runs on that tab (the acting rate). */
  readonly acting: (tab: TabId) => boolean
  /** Unsent bytes on the socket. */
  readonly backlog?: () => number
}

export interface Frames {
  /** `grover/frames`: start, change or (fps 0) stop the frames of one tab. */
  request(r: FramesNotification['params']): void
  /** Frames are being sent for this tab. */
  watching(tab: TabId): boolean
  stop(tab: TabId): void
  stopAll(): void
}

/** The rate a tab gets: what was asked, but at most 2 acting and 1 idle. */
export function rateFor(asked: number, acting: boolean): number {
  const cap = acting ? DEVICE_LIMITS.framesPerSecondActing : DEVICE_LIMITS.framesPerSecondIdle
  return Math.max(0, Math.min(asked, cap))
}

interface Watch {
  fps: number
  seq: number
  last: string | null
  timer: unknown
  busy: boolean
  gone: boolean
}

export function createFrames(d: FramesDeps): Frames {
  const timers = d.timers ?? realTimers
  const watches = new Map<TabId, Watch>()

  const stop = (tab: TabId): void => {
    const w = watches.get(tab)
    if (!w) return
    w.gone = true
    timers.clearTimeout(w.timer)
    watches.delete(tab)
  }

  const schedule = (tab: TabId, w: Watch): void => {
    if (w.gone) return
    const rate = rateFor(w.fps, d.acting(tab))
    w.timer = timers.setTimeout(() => void tick(tab, w), 1000 / (rate || 1))
  }

  async function tick(tab: TabId, w: Watch): Promise<void> {
    if (w.gone) return
    if (w.busy || (d.backlog?.() ?? 0) > FRAME_BACKLOG_MAX) return schedule(tab, w)
    w.busy = true
    try {
      const shot = await d.tabs.capture(tab, FRAME_SHOT)
      if (w.gone) return
      if (!shot.ok) {
        if (shot.code === 'not_found') return stop(tab)
        d.log('frame_failed', { tab, code: shot.code })
      } else if (shot.bytes <= FRAME_SHOT.maxBytes) {
        const hash = createHash('sha1').update(shot.jpeg).digest('hex')
        if (hash !== w.last && d.send({ tab, seq: w.seq, jpeg: shot.jpeg })) {
          w.last = hash
          w.seq++
        }
      }
    } catch {
      d.log('frame_failed', { tab, code: 'error' })
    } finally {
      w.busy = false
    }
    schedule(tab, w)
  }

  return {
    request({ tab, fps }) {
      if (fps <= 0) return stop(tab)
      const w = watches.get(tab)
      if (w) {
        w.fps = fps
        return
      }
      const fresh: Watch = { fps, seq: 0, last: null, timer: null, busy: false, gone: false }
      watches.set(tab, fresh)
      void tick(tab, fresh) // the first frame is sent at once, then at the rate
    },
    watching: (tab) => watches.has(tab),
    stop,
    stopAll: () => [...watches.keys()].forEach(stop),
  }
}
