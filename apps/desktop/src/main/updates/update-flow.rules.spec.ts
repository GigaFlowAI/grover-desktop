import { updateStateSchema, type UpdateFailure, type UpdateState } from '../../contracts/update'
import {
  SQUIRREL_QUIT_MS,
  createUpdateFlow,
  type InstallWay,
  type SquirrelWay,
} from './update-flow'
import { NOTES_WAIT_MS } from './release-check.rules'
import type { Staged } from './update-run'

// one update, start to restart.
const tick = (): Promise<void> => new Promise((r) => setImmediate(r))

function setup(o: { latest?: string | null; way?: 'install' | 'squirrel' | null } = {}) {
  const calls: string[] = []
  const timers: { fn: () => void; ms: number }[] = []
  /** The waits for the notes: the offer's own, and the next request's. */
  const waits: { fn: () => void; ms: number }[] = []
  const world = {
    latest: o.latest === undefined ? '1.1.0' : o.latest,
    now: 0,
    sessions: 0,
    squirrelThrows: false,
    tabs: false,
    /** What the next requests for the notes answer; then the notes. */
    notes: [] as (string[] | null | 'hangs')[],
    failure: null as { why: UpdateFailure; version: string } | null,
  }
  let finish: (r: Staged) => void = () => undefined
  let step: (name: string) => void = () => undefined
  let waiting: (v: boolean) => void = () => undefined
  let ended: (why: UpdateFailure) => void = () => undefined
  const install: InstallWay = {
    kind: 'install',
    latest: () => (calls.push('latest'), Promise.resolve(world.latest)),
    stage: (v, onStep) => {
      calls.push(`stage ${v}`)
      step = onStep
      return new Promise((r) => (finish = r))
    },
    swap: (v) => {
      calls.push(`swap ${v}`)
      return {
        waiting: new Promise((r) => (waiting = r)),
        ended: new Promise((r) => (ended = r)),
      }
    },
    takeFailure: () => {
      const f = world.failure
      world.failure = null
      return f
    },
    quit: () => void calls.push('quit'),
  }
  const squirrel: SquirrelWay = {
    kind: 'squirrel',
    quitAndInstall: () => {
      calls.push('quitAndInstall')
      if (world.squirrelThrows) throw new Error('no')
    },
  }
  const flow = createUpdateFlow({
    version: '1.0.0',
    way: () => (o.way === null ? null : o.way === 'squirrel' ? squirrel : install),
    changes: (v) => {
      calls.push(`notes ${v}`)
      const answer = world.notes.shift()
      if (answer === 'hangs') return new Promise(() => undefined)
      return Promise.resolve(answer === undefined ? [`What ${v} changed.`] : answer)
    },
    sessions: () => world.sessions,
    tabsOpen: () => Promise.resolve(world.tabs),
    sayOpened: () => void calls.push('opened'),
    beforeReplace: () => void calls.push('before replace'),
    afterKept: () => void calls.push('after kept'),
    shown: (on) => void calls.push(`shown ${on}`),
    now: () => world.now,
    // Squirrel's wait to quit is as long as one of the notes' waits, and only it is a restart's.
    later: (fn, ms) =>
      void (flow.state().state === 'restarting' && ms === SQUIRREL_QUIT_MS ? timers : waits).push({
        fn,
        ms,
      }),
    log: () => undefined,
  })
  const heard: UpdateState[] = []
  flow.onChange((s) => heard.push(updateStateSchema.parse(s)))
  return {
    flow,
    calls,
    timers,
    /** Ends the offer's wait for its notes. */
    stopWaiting: () => waits.filter((w) => w.ms === NOTES_WAIT_MS).forEach((w) => w.fn()),
    /** Every request for the notes that is due, in order; answers how long each one waited. */
    async askAgain() {
      const due = waits.splice(0).filter((w) => w.ms !== NOTES_WAIT_MS)
      for (const w of due) w.fn()
      await tick()
      return due.map((w) => w.ms)
    },
    asked: () => calls.filter((c) => c.startsWith('notes')).length,
    world,
    heard,
    finish: (r: Staged) => finish(r),
    step: (s: string) => step(s),
    waiting: (v: boolean) => waiting(v),
    ended: (w: UpdateFailure) => ended(w),
  }
}
const offer = { version: '1.1.0', changes: ['What 1.1.0 changed.'] }
async function ready(o: Parameters<typeof setup>[0] = {}) {
  const s = setup(o)
  s.flow.show(true)
  await tick()
  s.flow.start()
  s.finish({ ok: true, newSigner: false })
  await tick()
  expect(s.flow.state()).toEqual({ state: 'ready', ...offer, newSigner: false })
  return s
}

describe('looking for a newer release', () => {
  it('nothing is asked until a page says it draws the button', async () => {
    const s = setup()
    await s.flow.look()
    expect(s.flow.start()).toEqual({ state: 'none' })
    expect(await s.flow.restart({ stopSessions: true, closeTabs: true })).toEqual({
      answer: 'not_ready',
    })
    expect(s.calls).toEqual([])
    s.flow.show(true)
    await tick()
    expect(s.heard).toEqual([{ state: 'available', ...offer }])
  })

  it.each([
    ['the same version', '1.0.0'],
    ['an older one', '0.9.9'],
    ['offline', null],
  ])('%s: no offer', async (_what, latest) => {
    const s = setup({ latest })
    s.flow.show(true)
    await tick()
    expect(s.heard).toEqual([])
    expect(s.flow.state()).toEqual({ state: 'none' })
  })

  it('at most one look a minute; a newer release replaces the offer, one taken back ends it, offline changes nothing', async () => {
    const s = setup()
    s.flow.show(true)
    await tick()
    await s.flow.look()
    expect(s.calls.filter((c) => c === 'latest')).toHaveLength(1)
    const at = async (latest: string | null) => {
      s.world.now += 60_000
      s.world.latest = latest
      await s.flow.look()
      return s.flow.state()
    }
    expect(await at('1.2.0')).toMatchObject({ state: 'available', version: '1.2.0' })
    expect(await at(null)).toMatchObject({ state: 'available', version: '1.2.0' })
    expect(await at('1.0.0')).toEqual({ state: 'none' })
  })

  it('an app that can’t update itself answers none and asks nothing', async () => {
    const s = setup({ way: null })
    expect(s.flow.show(true)).toEqual({ state: 'none' })
    await tick()
    expect(s.flow.start()).toEqual({ state: 'none' })
    expect(s.calls).toEqual(['shown true'])
  })
})

describe('Update now', () => {
  it('gets ready while Grover runs, once however often it is pressed', async () => {
    const s = setup()
    s.flow.show(true)
    await tick()
    expect(s.flow.start()).toEqual({ state: 'preparing', ...offer, step: 'downloading' })
    s.flow.start()
    for (const step of ['checksum', 'contents', 'signing', 'copy']) s.step(step)
    s.finish({ ok: true, newSigner: true })
    await tick()
    expect(s.calls.filter((c) => c.startsWith('stage'))).toEqual(['stage 1.1.0'])
    expect(s.heard.slice(1).map((h) => ('step' in h ? h.step : h.state))).toEqual([
      'downloading',
      'checking',
      'signing',
      'checking',
      'ready',
    ])
    expect(s.flow.state()).toMatchObject({ newSigner: true })
    expect(s.calls).not.toContain('quit')
  })

  it('a failure says why and can be tried again', async () => {
    const s = setup()
    s.flow.show(true)
    await tick()
    s.flow.start()
    s.finish({ ok: false, why: 'checksum' })
    await tick()
    expect(s.flow.state()).toEqual({
      state: 'failed',
      ...offer,
      why: 'checksum',
      afterRestart: false,
    })
    s.world.now += 60_000
    await s.flow.look() // the same release: the reason stays
    expect(s.flow.state()).toMatchObject({ state: 'failed' })
    expect(s.flow.start()).toMatchObject({ state: 'preparing' })
  })

  it('quits only once the script waits for it', async () => {
    const s = await ready()
    const answer = s.flow.restart({ stopSessions: false, closeTabs: false })
    await tick()
    expect(s.calls).not.toContain('quit')
    s.waiting(true)
    expect(await answer).toEqual({ answer: 'restarting' })
    // The texts part is unregistered first: nothing of it keeps running from the old bundle.
    expect(s.calls.slice(-3)).toEqual(['swap 1.1.0', 'before replace', 'quit'])
    expect(await s.flow.restart({ stopSessions: true, closeTabs: true })).toEqual({
      answer: 'not_ready',
    })
  })

  it('the script gives up first: Grover keeps running and says why', async () => {
    const s = await ready()
    const answer = s.flow.restart({ stopSessions: false, closeTabs: false })
    await tick()
    s.waiting(false)
    s.ended('busy')
    await answer
    await tick()
    expect(s.calls).not.toContain('quit')
    expect(s.calls).not.toContain('before replace')
    expect(s.calls).toContain('after kept')
    expect(s.flow.state()).toMatchObject({ state: 'failed', why: 'busy', afterRestart: false })
  })

  it('running agent sessions are named first, and stopped only when told', async () => {
    const s = await ready()
    s.world.sessions = 2
    expect(await s.flow.restart({ stopSessions: false, closeTabs: false })).toEqual({
      answer: 'sessions',
      running: 2,
    })
    expect(s.flow.state()).toMatchObject({ state: 'ready' })
    void s.flow.restart({ stopSessions: true, closeTabs: true })
    expect(s.calls.at(-1)).toBe('swap 1.1.0')
  })

  it('a page open in one of Grover’s tabs is named first; the person’s yes restarts', async () => {
    const s = await ready()
    s.world.tabs = true
    s.world.sessions = 1
    expect(await s.flow.restart({ stopSessions: true, closeTabs: false })).toEqual({
      answer: 'tabs',
    })
    expect(s.flow.state()).toMatchObject({ state: 'ready' })
    expect(await s.flow.restart({ stopSessions: false, closeTabs: true })).toEqual({
      answer: 'sessions',
      running: 1,
    })
    void s.flow.restart({ stopSessions: true, closeTabs: true })
    expect(s.calls.at(-1)).toBe('swap 1.1.0')
  })

  it('asked twice while the tabs are looked at, it restarts once', async () => {
    const s = await ready()
    const ask = { stopSessions: false, closeTabs: false }
    void s.flow.restart(ask)
    expect(await s.flow.restart(ask)).toEqual({ answer: 'not_ready' })
    expect(s.calls.filter((c) => c.startsWith('swap'))).toHaveLength(1)
  })

  it('a page that went away can’t restart Grover; the next one finds the update ready', async () => {
    const s = await ready()
    s.flow.dropPage()
    expect(await s.flow.restart({ stopSessions: true, closeTabs: true })).toEqual({
      answer: 'not_ready',
    })
    expect(s.flow.show(true)).toMatchObject({ state: 'ready' })
  })

  it('a swap that failed after Grover quit is told at the next open, unless that version runs now', async () => {
    const s = setup()
    s.world.failure = { why: 'open', version: '1.1.0' }
    s.flow.show(true)
    await tick()
    expect(s.heard).toEqual([{ state: 'failed', ...offer, why: 'open', afterRestart: true }])
    const done = setup({ latest: '1.0.0' })
    done.world.failure = { why: 'open', version: '1.0.0' }
    done.flow.show(true)
    await tick()
    expect(done.heard).toEqual([])
  })
})

describe('an Apple-signed release uses the same button', () => {
  it('downloaded by Squirrel, it is ready at once; the button restarts through Squirrel', async () => {
    const s = setup({ way: 'squirrel' })
    s.flow.show(true)
    await s.flow.downloaded('1.1.0')
    expect(s.flow.state()).toEqual({ state: 'ready', ...offer, newSigner: false })
    expect(await s.flow.restart({ stopSessions: false, closeTabs: false })).toEqual({
      answer: 'restarting',
    })
    expect(s.calls).toEqual(['shown true', 'notes 1.1.0', 'before replace', 'quitAndInstall'])
  })

  it('with no page drawing the button it asks for nothing and says nothing', async () => {
    const s = setup({ way: 'squirrel' })
    const heard: string[] = []
    s.flow.onChange((u) => heard.push(u.state))
    await s.flow.downloaded('1.1.0')
    expect(s.flow.state()).toEqual({ state: 'none' })
    expect(heard).toEqual([])
    expect(s.calls).toEqual([])
    s.flow.show(true)
    await new Promise((r) => setImmediate(r))
    expect(s.flow.state()).toEqual({ state: 'ready', ...offer, newSigner: false })
  })

  it('Grover still running a minute after "Restarting…": it says so, texts come back, and Try again restarts', async () => {
    const s = setup({ way: 'squirrel' })
    s.flow.show(true)
    await s.flow.downloaded('1.1.0')
    await s.flow.restart({ stopSessions: false, closeTabs: false })
    expect(s.flow.state()).toMatchObject({ state: 'restarting' })
    expect(s.timers.map((t) => t.ms)).toEqual([SQUIRREL_QUIT_MS])
    s.timers[0]?.fn()
    expect(s.flow.state()).toEqual({ state: 'failed', ...offer, why: 'quit', afterRestart: false })
    expect(s.calls.at(-1)).toBe('after kept')
    // Nothing is downloaded or signed again: Squirrel still has it.
    expect(s.flow.start()).toEqual({ state: 'ready', ...offer, newSigner: false })
    expect(await s.flow.restart({ stopSessions: false, closeTabs: false })).toEqual({
      answer: 'restarting',
    })
    // The first try's timer says nothing about the second.
    s.timers[0]?.fn()
    expect(s.flow.state()).toMatchObject({ state: 'restarting' })
    s.timers[1]?.fn()
    expect(s.flow.state()).toMatchObject({ state: 'failed' })
  })

  it('Squirrel’s own error ends the wait at once, and means nothing at any other time', async () => {
    const s = setup({ way: 'squirrel' })
    s.flow.show(true)
    await s.flow.downloaded('1.1.0')
    s.flow.restartFailed() // a failed check, not a restart
    expect(s.flow.state()).toMatchObject({ state: 'ready' })
    await s.flow.restart({ stopSessions: false, closeTabs: false })
    s.flow.restartFailed()
    expect(s.flow.state()).toMatchObject({ state: 'failed', why: 'quit' })
    s.flow.start()
    s.world.squirrelThrows = true
    await s.flow.restart({ stopSessions: false, closeTabs: false })
    expect(s.flow.state()).toMatchObject({ state: 'failed', why: 'quit' })
    expect(s.calls.filter((c) => c === 'after kept')).toHaveLength(2)
  })

  it('never an older one', async () => {
    const s = setup({ way: 'squirrel' })
    s.flow.show(true)
    await s.flow.downloaded('0.9.0')
    expect(s.flow.state()).toEqual({ state: 'none' })
  })
})

describe('what a release changed, when a request for it fails', () => {
  const none = { version: '1.1.0', changes: [] }
  const failing = async (notes: (string[] | null | 'hangs')[], way?: 'squirrel') => {
    const s = setup(way ? { way } : {})
    s.world.notes = notes
    s.flow.show(true)
    if (way) await s.flow.downloaded('1.1.0')
    await tick()
    return s
  }

  it('one failed request: offered at once without the notes, which join it by themselves', async () => {
    const s = await failing([null])
    expect(s.heard).toEqual([{ state: 'available', ...none }])
    expect(await s.askAgain()).toEqual([5_000])
    expect(s.heard).toEqual([
      { state: 'available', ...none },
      { state: 'available', ...offer },
    ])
    expect(await s.askAgain()).toEqual([])
    expect(s.asked()).toBe(2)
  })

  it('several failed requests: asked ever less often until they come', async () => {
    const s = await failing([null, null, null, null, null])
    const waited: number[] = []
    for (let n = 0; n < 5; n++) {
      expect(s.flow.state()).toEqual({ state: 'available', ...none })
      waited.push(...(await s.askAgain()))
    }
    expect(waited).toEqual([5_000, 15_000, 60_000, 300_000, 300_000])
    expect(s.flow.state()).toEqual({ state: 'available', ...offer })
  })

  it('they never load: the update still gets ready and installs', async () => {
    const s = await failing(Array.from({ length: 20 }, () => null))
    expect(s.flow.start()).toEqual({ state: 'preparing', ...none, step: 'downloading' })
    await s.askAgain()
    s.finish({ ok: true, newSigner: false })
    await tick()
    await s.askAgain()
    expect(s.flow.state()).toEqual({ state: 'ready', ...none, newSigner: false })
    const answer = s.flow.restart({ stopSessions: false, closeTabs: false })
    await tick()
    s.waiting(true)
    expect(await answer).toEqual({ answer: 'restarting' })
    expect(s.calls.slice(-3)).toEqual(['swap 1.1.0', 'before replace', 'quit'])
  })

  it('a request that never answers holds the offer up for 3 seconds at most, and the update installs', async () => {
    const s = await failing(['hangs'])
    expect(s.flow.state()).toEqual({ state: 'none' })
    s.stopWaiting()
    await tick()
    expect(s.flow.state()).toEqual({ state: 'available', ...none })
    s.flow.start()
    s.finish({ ok: true, newSigner: false })
    await tick()
    const answer = s.flow.restart({ stopSessions: false, closeTabs: false })
    await tick()
    s.waiting(true)
    expect(await answer).toEqual({ answer: 'restarting' })
    expect(s.calls.slice(-3)).toEqual(['swap 1.1.0', 'before replace', 'quit'])
  })

  it('notes that come while the update gets ready stay with it, ready or failed', async () => {
    for (const [end, state] of [
      [
        { ok: true, newSigner: true },
        { state: 'ready', newSigner: true },
      ],
      [
        { ok: false, why: 'copy' },
        { state: 'failed', why: 'copy', afterRestart: false },
      ],
    ] as const) {
      const s = await failing([null])
      s.flow.start()
      s.step('signing')
      await s.askAgain()
      expect(s.flow.state()).toEqual({ state: 'preparing', ...offer, step: 'signing' })
      s.finish(end)
      await tick()
      expect(s.flow.state()).toEqual({ ...state, ...offer })
    }
  })

  it('notes that come during a restart stay with it when the swap fails', async () => {
    const s = await failing([null])
    s.flow.start()
    s.finish({ ok: true, newSigner: false })
    await tick()
    const answer = s.flow.restart({ stopSessions: false, closeTabs: false })
    await tick()
    await s.askAgain()
    s.waiting(false)
    s.ended('busy')
    await answer
    await tick()
    expect(s.flow.state()).toMatchObject({ state: 'failed', why: 'busy', ...offer })
  })

  it('an update Squirrel downloaded gets its notes the same way', async () => {
    const s = await failing([null, null], 'squirrel')
    expect(s.flow.state()).toEqual({ state: 'ready', ...none, newSigner: false })
    await s.askAgain()
    await s.askAgain()
    expect(s.flow.state()).toEqual({ state: 'ready', ...offer, newSigner: false })
  })

  it('a release that has none is asked once', async () => {
    const s = await failing([[]])
    expect(s.flow.state()).toEqual({ state: 'available', ...none })
    expect(await s.askAgain()).toEqual([])
    s.flow.show(true)
    await tick()
    expect(s.asked()).toBe(1)
  })

  it('nothing is asked while no page draws the button; the next page brings the notes', async () => {
    const s = await failing([null])
    s.flow.show(true) // again, by the same page: no sooner than it was due
    await tick()
    expect(s.asked()).toBe(1)
    s.flow.dropPage()
    await s.askAgain()
    expect(s.asked()).toBe(1)
    s.flow.show(true)
    await tick()
    expect(s.flow.state()).toEqual({ state: 'available', ...offer })
  })

  it('a newer release takes over: the older one’s notes are neither shown on it nor asked for again', async () => {
    const s = await failing([null])
    s.world.latest = '1.2.0'
    s.world.now += 60_000
    await s.flow.look()
    await s.askAgain()
    expect(s.flow.state()).toEqual({
      state: 'available',
      version: '1.2.0',
      changes: ['What 1.2.0 changed.'],
    })
    expect(s.calls.filter((c) => c === 'notes 1.1.0')).toHaveLength(1)
  })
})
