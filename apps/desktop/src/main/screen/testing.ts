import {
  createScreenShare,
  type RawDisplay,
  type ScreenShare,
  type ScreenWindow,
} from './screen-share'
import { memoryScreenStore } from './screen-store'

// The specs' `screen@1`: the real rules over fake displays, windows, timers and capture sources.

export const ORIGIN = 'https://app.example.test'
export const BUILT_IN: RawDisplay = {
  id: 1,
  label: 'Built-in Retina Display',
  bounds: { x: 0, y: 0, width: 1512, height: 982 },
  size: { width: 1512, height: 982 },
}
export const DELL: RawDisplay = {
  id: 69733378,
  label: 'DELL U2720Q',
  bounds: { x: 1512, y: 0, width: 2560, height: 1440 },
  size: { width: 2560, height: 1440 },
}
/** The main view's top frame on the Grover origin. */
export const MAIN = { isMainTopFrame: true, url: `${ORIGIN}/c/th_crew` } as const

export interface FakeWindow extends ScreenWindow {
  protected: boolean
  destroyed: boolean
  bounds: { x: number; y: number; width: number; height: number }
}

export interface Source {
  readonly id: string
}

export interface ScreenUnderTest {
  readonly share: ScreenShare<Source>
  readonly windows: FakeWindow[]
  /** What happened, in order: `protect`, `unprotect`, `source <id>`, and what a spec adds. */
  readonly events: string[]
  readonly logs: string[]
  readonly store: ReturnType<typeof memoryScreenStore>
  /** Opens a Grover window (`browser-window-created` fires for it). */
  open(bounds?: FakeWindow['bounds']): FakeWindow
  removeDisplay(id: number): void
  setPreflight(v: string): void
  /** Moves the fake clock on, running every timer and interval due. */
  advance(ms: number): void
  /** How many `desktopCapturer` lookups ran (none before an armed request). */
  lookups(): number
  /** How many times a detached DevTools was closed as protection started. */
  closedUnhidable(): number
  /** Makes the next lookups throw, as a failing `desktopCapturer.getSources` does. */
  failLookups(on: boolean): void
}

export function screenUnderTest(
  o: {
    preflight?: string
    asked?: boolean
    displays?: RawDisplay[]
  } = {},
): ScreenUnderTest {
  let preflight = o.preflight ?? 'granted'
  let displays = o.displays ?? [BUILT_IN, DELL]
  const store = memoryScreenStore(o.asked ?? false)
  const events: string[] = []
  const logs: string[] = []
  const windows: FakeWindow[] = []
  const created = new Set<(w: ScreenWindow) => void>()
  const removed = new Set<(id: number) => void>()
  let now = 0
  let lookups = 0
  let closed = 0
  let failing = false
  const timers: Array<{ at: number; every: number | null; fn: () => void; live: boolean }> = []
  const schedule = (fn: () => void, ms: number, every: boolean): (() => void) => {
    const t = { at: now + ms, every: every ? ms : null, fn, live: true }
    timers.push(t)
    return () => void (t.live = false)
  }
  const fakeWindow = (bounds: FakeWindow['bounds']): FakeWindow => {
    const w: FakeWindow = {
      protected: false,
      destroyed: false,
      bounds,
      setContentProtection(on) {
        w.protected = on
        events.push(on ? 'protect' : 'unprotect')
      },
      getBounds: () => w.bounds,
      isDestroyed: () => w.destroyed,
    }
    return w
  }
  windows.push(fakeWindow({ x: 100, y: 80, width: 1200, height: 800 }))
  const share = createScreenShare<Source>({
    origin: ORIGIN,
    preflight: () => preflight,
    asked: store,
    displays: () => displays,
    primaryId: () => displays[0]?.id ?? null,
    windows: () => windows.filter((w) => !w.destroyed),
    onWindowCreated(fn) {
      created.add(fn)
      return () => void created.delete(fn)
    },
    onDisplayRemoved(fn) {
      removed.add(fn)
      return () => void removed.delete(fn)
    },
    closeUnhidable: () => void closed++,
    sourceOf(id) {
      lookups++
      if (failing) return Promise.reject(new Error('getSources failed'))
      events.push(`source ${id}`)
      return Promise.resolve(
        displays.some((d) => String(d.id) === id) ? { id: `screen:${id}:0` } : null,
      )
    },
    log: (e) => void logs.push(e),
    later: (fn, ms) => schedule(fn, ms, false),
    every: (fn, ms) => schedule(fn, ms, true),
  })
  return {
    share,
    windows,
    events,
    logs,
    store,
    open(bounds = { x: 1600, y: 100, width: 500, height: 700 }) {
      const w = fakeWindow(bounds)
      windows.push(w)
      for (const fn of [...created]) fn(w)
      return w
    },
    removeDisplay(id) {
      displays = displays.filter((d) => d.id !== id)
      for (const fn of [...removed]) fn(id)
    },
    setPreflight: (v) => void (preflight = v),
    advance(ms) {
      const end = now + ms
      for (;;) {
        const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0]
        if (!due) break
        now = due.at
        if (due.every === null) due.live = false
        else due.at += due.every
        due.fn()
      }
      now = end
    },
    lookups: () => lookups,
    closedUnhidable: () => closed,
    failLookups: (on) => void (failing = on),
  }
}
