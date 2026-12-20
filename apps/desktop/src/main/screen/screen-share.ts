import {
  SCREEN_ARM_MS,
  SCREEN_DISPLAYS_MAX,
  SCREEN_WINDOWS_MAX,
  type ScreenArmed,
  type ScreenDisplay,
  type ScreenEnded,
  type ScreenRect,
  type ScreenStatus,
} from '../../contracts/screen'
import type { ScreenBridge } from './screen-api'

// the
// rules of `screen@1`, with no Electron (`screen-electron.ts` hands in the ports). The desktop gives
// a machine power only: it arms one display for the page's next `getDisplayMedia`, hides
// Grover's windows from capture while that arm or its track lives, and says when a track ended
// outside the page. Every word and product rule is the page's.

/** A Grover window, as content protection and the masking fallback see it. */
export interface ScreenWindow {
  setContentProtection(on: boolean): void
  getBounds(): { x: number; y: number; width: number; height: number }
  isDestroyed(): boolean
}

/** A display as Electron's `screen.getAllDisplays()` gives it (DIP). */
export interface RawDisplay {
  readonly id: number
  readonly label: string
  readonly bounds: { x: number; y: number; width: number; height: number }
  readonly size: { width: number; height: number }
}

/** The desktop's own `screenAsked` mark: macOS's prompt was shown once (the preflight can't say). */
export interface ScreenAskedStore {
  read(): boolean
  mark(): void
}

/** Who asked for display media: the frame, as the request handler sees it. */
export interface DisplayAsk {
  /** The main view's top frame (not a tab view, the canvas view or an iframe). */
  readonly isMainTopFrame: boolean
  /** The asking frame's URL. */
  readonly url: string
}

export interface ScreenPorts<S> {
  /** The Grover origin: only its main view's top frame may capture. */
  readonly origin: string
  /** `systemPreferences.getMediaAccessStatus('screen')`: cached by macOS for the process. */
  preflight(): string
  readonly asked: ScreenAskedStore
  displays(): readonly RawDisplay[]
  primaryId(): number | null
  /** Every Grover window open now (the main window, OAuth children). */
  windows(): readonly ScreenWindow[]
  /** A window was created (`browser-window-created`, or announced by `announceWindow`). */
  onWindowCreated(fn: (w: ScreenWindow) => void): () => void
  /** Closes what content protection can't reach (a detached DevTools), as protection starts. */
  closeUnhidable?(): void
  /** A display was removed (`display-removed`). */
  onDisplayRemoved(fn: (id: number) => void): () => void
  /** The capture source of display `id` (`desktopCapturer`); null when there is none. */
  sourceOf(id: string): Promise<S | null>
  readonly log?: (event: string) => void
  /** Timers, for specs; default setTimeout and setInterval, unref'd. */
  readonly later?: (fn: () => void, ms: number) => () => void
  readonly every?: (fn: () => void, ms: number) => () => void
}

/** While a track is live and macOS said granted, the preflight is read this often. */
export const SCREEN_PERMISSION_POLL_MS = 2_000

export interface ScreenShare<S> extends ScreenBridge {
  /**
   * The display-media request handler's answer: the armed display's source for the main view's top
   * frame on the Grover origin, once; null (refused) for anything else.
   */
  request(ask: DisplayAsk): Promise<S | null>
  /** Whether an arm is waiting: the only time the main view may be granted `display-capture`. */
  armed(): boolean
  /** Whether content protection is on now (an arm waits or a track is live). */
  protecting(): boolean
  /** The app quits: protection off, every timer stopped. */
  close(): void
}

const defaultLater = (fn: () => void, ms: number): (() => void) => {
  const t = setTimeout(fn, ms)
  t.unref?.()
  return () => clearTimeout(t)
}
const defaultEvery = (fn: () => void, ms: number): (() => void) => {
  const t = setInterval(fn, ms)
  t.unref?.()
  return () => clearInterval(t)
}

/** The origin of `url`, or null. */
const originOf = (url: string): string | null => {
  try {
    const o = new URL(url).origin
    return o === 'null' ? null : o
  } catch {
    return null
  }
}

/** `status`: the preflight's yes, else the desktop's mark tells denied from not asked. */
export function screenStatus(preflight: string, asked: boolean): ScreenStatus {
  if (preflight === 'granted') return 'granted'
  return asked ? 'denied' : 'not-asked'
}

/** `displays`: id, macOS's name, the menu-bar display, the size; at most SCREEN_DISPLAYS_MAX. */
export function listDisplays(raw: readonly RawDisplay[], primary: number | null): ScreenDisplay[] {
  return raw.slice(0, SCREEN_DISPLAYS_MAX).map((d) => ({
    id: String(d.id),
    name: d.label.slice(0, 200),
    primary: d.id === primary,
    width: Math.max(0, Math.round(d.size.width)),
    height: Math.max(0, Math.round(d.size.height)),
  }))
}

/** `ownWindows`: each window's part on the display, from the display's top left, in points. */
export function windowsOn(display: RawDisplay, windows: readonly ScreenWindow[]): ScreenRect[] {
  const d = display.bounds
  const out: ScreenRect[] = []
  for (const w of windows) {
    if (w.isDestroyed()) continue
    const b = w.getBounds()
    const x0 = Math.max(b.x, d.x)
    const y0 = Math.max(b.y, d.y)
    const x1 = Math.min(b.x + b.width, d.x + d.width)
    const y1 = Math.min(b.y + b.height, d.y + d.height)
    if (x1 <= x0 || y1 <= y0) continue
    out.push({ x: x0 - d.x, y: y0 - d.y, width: x1 - x0, height: y1 - y0 })
    if (out.length >= SCREEN_WINDOWS_MAX) break
  }
  return out
}

export function createScreenShare<S>(p: ScreenPorts<S>): ScreenShare<S> {
  const later = p.later ?? defaultLater
  const every = p.every ?? defaultEvery
  const log = (event: string): void => {
    try {
      p.log?.(event)
    } catch {
      // a failing logger never changes an answer
    }
  }
  const listeners = new Set<(why: ScreenEnded) => void>()
  /** The one waiting arm: its display, and the timer that lapses it. */
  let pending: { id: string; cancel: () => void } | null = null
  /** The displays whose track the handler answered and that haven't ended. */
  const live = new Set<string>()
  /**
   * Requests that took the arm and still await their capture source. Protection holds while any
   * does: a source that resolves goes live at once, so nothing may lift protection under it.
   */
  let capturing = 0
  /** Content protection: on while an arm waits or a track lives. */
  let protectedWindows: ScreenWindow[] = []
  let stopCreated: (() => void) | null = null
  let stopRemoved: (() => void) | null = null
  let stopPoll: (() => void) | null = null
  let bound: { account: string | null } | null = null
  /** Bumped by every end, so a capture that resolves after one is dropped. */
  let generation = 0

  const protect = (w: ScreenWindow): void => {
    if (w.isDestroyed() || protectedWindows.includes(w)) return
    w.setContentProtection(true)
    protectedWindows.push(w)
  }
  const protectAll = (): void => {
    try {
      p.closeUnhidable?.()
    } catch {
      // nothing to close, or it went meanwhile
    }
    for (const w of p.windows()) protect(w)
    // A window opened while protecting (an OAuth child, DevTools) is protected at once.
    stopCreated ??= p.onWindowCreated((w) => protect(w))
  }
  const unprotectAll = (): void => {
    stopCreated?.()
    stopCreated = null
    for (const w of protectedWindows) {
      try {
        if (!w.isDestroyed()) w.setContentProtection(false)
      } catch {
        // a window that went meanwhile keeps nothing
      }
    }
    protectedWindows = []
  }
  const settle = (): void => {
    if (pending === null && live.size === 0 && capturing === 0) {
      unprotectAll()
      stopPoll?.()
      stopPoll = null
      stopRemoved?.()
      stopRemoved = null
    }
  }
  const clearPending = (): void => {
    pending?.cancel()
    pending = null
  }
  const tell = (why: ScreenEnded): void => {
    for (const fn of [...listeners]) {
      try {
        fn(why)
      } catch {
        // one listener's failure never stops another
      }
    }
  }
  /**
   * Every arm and track ends, and a capture still being looked up is dropped (`generation`); the
   * page hears why (unless it is gone or ended them itself). Answers whether anything ended.
   */
  const endAll = (why: ScreenEnded | null): boolean => {
    const had = pending !== null || live.size > 0 || capturing > 0
    generation++
    clearPending()
    live.clear()
    settle()
    if (had && why) {
      log(`screen_ended_${why}`)
      tell(why)
    }
    return had
  }
  const watchDisplays = (): void => {
    stopRemoved ??= p.onDisplayRemoved((id) => {
      const gone = String(id)
      if (pending?.id === gone) clearPending()
      if (!live.has(gone)) return settle()
      live.delete(gone)
      settle()
      log('screen_ended_display')
      tell('display')
    })
  }
  const status = (): ScreenStatus => screenStatus(p.preflight(), p.asked.read())

  function arm(id: string): ScreenArmed {
    if (!p.displays().some((d) => String(d.id) === id)) return 'unknown'
    if (status() === 'denied') return 'denied'
    clearPending()
    // Grover's windows are hidden before the page hears `armed`.
    protectAll()
    watchDisplays()
    const timer = later(() => {
      if (pending?.id !== id) return
      pending = null
      log('screen_arm_lapsed')
      settle()
    }, SCREEN_ARM_MS)
    pending = { id, cancel: timer }
    return 'armed'
  }

  return {
    status: () => Promise.resolve(status()),
    displays: () => Promise.resolve(listDisplays(p.displays(), p.primaryId())),
    arm: (id) => Promise.resolve(arm(id)),
    ownWindows(id) {
      const d = p.displays().find((x) => String(x.id) === id)
      return Promise.resolve(d ? windowsOn(d, p.windows()) : [])
    },
    onEnded(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    account(account, reason) {
      // A refused call sent the page to sign in (`unauthorized`): nothing ends.
      if (account === null && reason === 'unauthorized') return Promise.resolve(null)
      const changed = bound !== null && bound.account !== account
      bound = { account }
      if (changed || account === null) endAll('account')
      return Promise.resolve(null)
    },
    dropPage() {
      endAll(null)
    },
    release() {
      // the page stopped its track first (or gave up before capturing), so no
      // pixel can be captured when protection comes off. It is `dropPage` under the page's own
      // name: a waiting arm lapses, a capture still being looked up is dropped, the live track is
      // forgotten, protection and the permission poll stop; idempotent, and no onEnded follows.
      if (endAll(null)) log('screen_released')
      return Promise.resolve(null)
    },
    async request(ask) {
      // the main view's top frame on the Grover origin, armed, once; else refused.
      if (!ask.isMainTopFrame || originOf(ask.url) !== p.origin) {
        log('screen_request_refused_frame')
        return null
      }
      if (!pending) {
        log('screen_request_refused_unarmed')
        return null
      }
      const id = pending.id
      const at = generation
      clearPending()
      capturing++
      const before = p.preflight()
      let source: S | null = null
      let looked = false
      try {
        source = await p.sourceOf(id)
        looked = true
      } catch {
        source = null
      } finally {
        capturing--
      }
      // the first capture is where macOS shows its own prompt; after it, not asked is
      // denied. A lookup that failed showed nothing, so it marks nothing.
      if (looked && before !== 'granted' && !p.asked.read()) p.asked.mark()
      if (at !== generation) {
        // the page released, the account changed or the page went meanwhile
        log('screen_request_ended')
        settle()
        return null
      }
      // The display went while its source was looked up: nothing goes live on it.
      if (source !== null && !p.displays().some((d) => String(d.id) === id)) source = null
      if (source === null) {
        log('screen_request_no_source')
        settle()
        return null
      }
      live.add(id)
      // 21a: the preflight may be cached for the process; it is read only once macOS said yes.
      if (before === 'granted')
        stopPoll ??= every(() => {
          if (live.size > 0 && p.preflight() !== 'granted') endAll('permission')
        }, SCREEN_PERMISSION_POLL_MS)
      return source
    },
    armed: () => pending !== null,
    protecting: () => protectedWindows.length > 0 || stopCreated !== null,
    close() {
      endAll(null)
      listeners.clear()
    },
  }
}
