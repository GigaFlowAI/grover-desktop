import type { TabId } from '../../contracts/bridge'
import { DEVICE_LIMITS } from '../../contracts/device'
import { TAB_IDLE_MS } from '../../contracts/tabs'
import type { Timers } from '../capture/frames'
import { realTimers } from '../capture/frames'

// at most 4 calls run at once, a step that takes more than
// 30 s is `timeout`, and a tab with no step for 30 minutes is closed and reported `failed` (`idle`).

export type Limited<T> =
  | { readonly kind: 'done'; readonly value: T }
  | { readonly kind: 'busy' }
  | { readonly kind: 'timeout' }

export interface Gate {
  /** Runs `fn` now if fewer than 4 run; otherwise `busy` without running it. */
  run<T>(fn: () => Promise<T>): Promise<Limited<T>>
  inFlight(): number
}

export function createGate(o: { max?: number; timeoutMs?: number; timers?: Timers } = {}): Gate {
  const max = o.max ?? DEVICE_LIMITS.concurrentCalls
  const timeoutMs = o.timeoutMs ?? DEVICE_LIMITS.stepTimeoutMs
  const timers = o.timers ?? realTimers
  let running = 0
  return {
    inFlight: () => running,
    async run<T>(fn: () => Promise<T>): Promise<Limited<T>> {
      if (running >= max) return { kind: 'busy' }
      running++
      let timer: unknown
      try {
        const late = new Promise<{ kind: 'timeout' }>((resolve) => {
          timer = timers.setTimeout(() => resolve({ kind: 'timeout' }), timeoutMs)
        })
        const work = fn().then((value) => ({ kind: 'done' as const, value }))
        work.catch(() => undefined) // a step that lost the race may still fail later
        return await Promise.race([work, late])
      } finally {
        timers.clearTimeout(timer)
        running--
      }
    },
  }
}

export interface Idle {
  /** A step (or an open) happened on this tab: restart its 30 minutes. */
  touch(tab: TabId): void
  forget(tab: TabId): void
  stop(): void
}

export function createIdle(o: {
  /** The tab had no step for the whole time: close it and say `failed` (`idle`). */
  onIdle: (tab: TabId) => void | Promise<void>
  timers?: Timers
  ms?: number
}): Idle {
  const timers = o.timers ?? realTimers
  const ms = o.ms ?? TAB_IDLE_MS
  const handles = new Map<TabId, unknown>()
  const forget = (tab: TabId): void => {
    if (handles.has(tab)) timers.clearTimeout(handles.get(tab))
    handles.delete(tab)
  }
  return {
    touch(tab) {
      forget(tab)
      handles.set(
        tab,
        timers.setTimeout(() => {
          handles.delete(tab)
          void Promise.resolve(o.onIdle(tab)).catch(() => undefined)
        }, ms),
      )
    },
    forget,
    stop: () => [...handles.keys()].forEach(forget),
  }
}
