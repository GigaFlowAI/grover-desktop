import {
  startLaunchSweep,
  SWEEP_RETRY_MS,
  type SessionSweepClient,
  type SweepClock,
} from './session-sweep'

// at launch the desktop tells the API which
// local sessions it runs (none: a LocalHost session never outlives the app), so the API ends the
// rows a quit or crash left live. The client is an interface (the app wires the route later).

/** A clock the spec runs by hand. */
function handClock() {
  const due: { ms: number; run: () => void; cancelled: boolean }[] = []
  const clock: SweepClock = {
    after(ms, run) {
      const t = { ms, run, cancelled: false }
      due.push(t)
      return () => void (t.cancelled = true)
    },
  }
  const fire = (): void => {
    const t = due.shift()
    if (t && !t.cancelled) t.run()
  }
  return { clock, due, fire }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('the launch sweep', () => {
  it('it sends the sessions live now and settles swept, logging how many ended', async () => {
    const calls: (readonly string[])[] = []
    const client: SessionSweepClient = {
      endMissing: (live) => (calls.push(live), Promise.resolve(2)),
    }
    const logs: string[] = []
    const sweep = startLaunchSweep({
      client,
      live: () => [],
      log: (e, f) => logs.push(`${e} ${JSON.stringify(f ?? {})}`),
    })
    await expect(sweep.done).resolves.toBe('swept')
    expect(calls).toEqual([[]])
    expect(logs).toEqual(['ags_sweep_done {"ended":2,"tries":1}'])
  })

  it('with no client wired it sweeps nothing and says so once', async () => {
    const logs: string[] = []
    const sweep = startLaunchSweep({ client: null, live: () => [], log: (e) => logs.push(e) })
    await expect(sweep.done).resolves.toBe('unwired')
    expect(logs).toEqual(['ags_sweep_unwired'])
  })

  it('a failed try is tried again after the retry delay, with the sessions live then', async () => {
    const { clock, due, fire } = handClock()
    let fail = true
    const calls: (readonly string[])[] = []
    const client: SessionSweepClient = {
      endMissing: (live) => (
        calls.push(live),
        fail ? Promise.reject(new Error('offline')) : Promise.resolve(0)
      ),
    }
    let live: string[] = []
    const logs: string[] = []
    const sweep = startLaunchSweep({ client, live: () => live, clock, log: (e) => logs.push(e) })
    await tick()
    expect(due.map((t) => t.ms)).toEqual([SWEEP_RETRY_MS])
    expect(SWEEP_RETRY_MS).toBe(60_000)
    fail = false
    live = ['s-1']
    fire()
    await expect(sweep.done).resolves.toBe('swept')
    expect(calls).toEqual([[], ['s-1']])
    expect(logs).toEqual(['ags_sweep_failed', 'ags_sweep_done'])
  })

  it('stopping (the app quits) cancels a pending retry and settles stopped', async () => {
    const { clock, due } = handClock()
    const client: SessionSweepClient = { endMissing: () => Promise.reject(new Error('offline')) }
    const sweep = startLaunchSweep({ client, live: () => [], clock })
    await tick()
    expect(due).toHaveLength(1)
    sweep.stop()
    expect(due[0]?.cancelled).toBe(true)
    await expect(sweep.done).resolves.toBe('stopped')
  })

  it('a throwing logger or live list never stops the sweep', async () => {
    const calls: (readonly string[])[] = []
    const sweep = startLaunchSweep({
      client: { endMissing: (live) => (calls.push(live), Promise.resolve(0)) },
      live: () => {
        throw new Error('broken')
      },
      log: () => {
        throw new Error('broken logger')
      },
    })
    await expect(sweep.done).resolves.toBe('swept')
    expect(calls).toEqual([[]])
  })
})
