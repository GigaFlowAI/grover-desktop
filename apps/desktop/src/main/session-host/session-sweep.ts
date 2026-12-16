// the launch sweep. A desktop that was gone
// (quit, crashed, asleep) may have left `agent_session` rows live on the API, marked offline. A
// LocalHost session never outlives the app, so at launch this Mac holds none of them: the
// sweep tells the API which sessions this desktop runs now (none, at launch) and the API ends
// every other live local row of this desktop. Until it succeeds it is tried again; with no client
// wired it does nothing and says so once.

/** The API's side of the sweep, behind an interface (the route is the API's; the app wires it). */
export interface SessionSweepClient {
  /** Ends this desktop's live local rows whose session is not in `live`; answers how many ended. */
  endMissing(live: readonly string[]): Promise<number>
}

export interface SweepClock {
  /** Runs `run` after `ms`; returns its cancel. */
  after(ms: number, run: () => void): () => void
}

export type SweepLog = (event: string, fields?: Readonly<Record<string, number>>) => void

export interface LaunchSweepOptions {
  /** Null until the app wires the route: then nothing is swept. */
  readonly client: SessionSweepClient | null
  /** The sessions live on this Mac when the sweep runs. */
  readonly live: () => readonly string[]
  readonly clock?: SweepClock
  /** How long after a failed try the next one runs (default `SWEEP_RETRY_MS`). */
  readonly retryMs?: number
  readonly log?: SweepLog
}

export const SWEEP_RETRY_MS = 60_000

export type SweepOutcome = 'swept' | 'unwired' | 'stopped'

export interface LaunchSweep {
  /** Settles once: swept, unwired (no client), or stopped (the app quit before a try succeeded). */
  readonly done: Promise<SweepOutcome>
  stop(): void
}

const timers: SweepClock = {
  after(ms, run) {
    const t = setTimeout(run, ms)
    t.unref?.()
    return () => clearTimeout(t)
  },
}

export function startLaunchSweep(o: LaunchSweepOptions): LaunchSweep {
  const log: SweepLog = (event, fields) => {
    try {
      o.log?.(event, fields)
    } catch {
      // a failing logger never stops the sweep
    }
  }
  let settle: (out: SweepOutcome) => void = () => undefined
  const done = new Promise<SweepOutcome>((r) => (settle = r))
  let over = false
  let cancel: () => void = () => undefined
  const finish = (out: SweepOutcome): void => {
    if (over) return
    over = true
    cancel()
    settle(out)
  }
  const client = o.client
  if (!client) {
    log('ags_sweep_unwired')
    finish('unwired')
    return { done, stop: () => undefined }
  }
  let tries = 0
  const attempt = (): void => {
    if (over) return
    tries++
    let live: readonly string[]
    try {
      live = o.live()
    } catch {
      live = []
    }
    void client.endMissing(live).then(
      (ended) => {
        if (over) return
        log('ags_sweep_done', { ended, tries })
        finish('swept')
      },
      () => {
        if (over) return
        log('ags_sweep_failed', { tries })
        cancel = (o.clock ?? timers).after(o.retryMs ?? SWEEP_RETRY_MS, attempt)
      },
    )
  }
  attempt()
  return { done, stop: () => finish('stopped') }
}
