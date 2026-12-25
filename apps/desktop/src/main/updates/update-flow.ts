import type { UpdateFailure, UpdateState } from '../../contracts/update'
import { NOTES_WAIT_MS, isNewer, lookNow, notesRetryMs, shownStep } from './release-check.rules'
import type { UpdateBridge } from './update-api'
import type { Staged, Swap } from './update-run'

// one update from "there is a newer
// release" to "restarting", with no Electron. Two ways to install it, one button:
//   install    a release Apple didn't sign: this app's own updater script (update-run.ts);
//   squirrel   an Apple-signed release: Squirrel already downloaded it, only the restart is left.

/** how long Squirrel may take to quit Grover for an update before it has failed. */
export const SQUIRREL_QUIT_MS = 60_000

export interface InstallWay {
  readonly kind: 'install'
  latest(): Promise<string | null>
  stage(version: string, onStep: (name: string) => void): Promise<Staged>
  swap(version: string): Swap
  /** Why the last update failed after Grover quit, once. */
  takeFailure(): { why: UpdateFailure; version: string } | null
  quit(): void
}

export interface SquirrelWay {
  readonly kind: 'squirrel'
  quitAndInstall(): void
}

export interface UpdateFlowDeps {
  /** The running version. */
  readonly version: string
  /** How this app updates; null while (or because) it can't. */
  way(): InstallWay | SquirrelWay | null
  /** What that version changed (none when it doesn't say); null when the request failed. */
  changes(version: string): Promise<string[] | null>
  /** Agent sessions running on this computer. */
  sessions(): number
  /** Is a page open in any of Grover's own tabs, on screen or not? What is typed there would go. */
  tabsOpen(): Promise<boolean>
  sayOpened(): void
  /** The app's bundle is about to be replaced (the texts part is unregistered). */
  beforeReplace(): void
  /** It wasn't replaced after all. */
  afterKept(): void
  /** The page began (or stopped) drawing the button. */
  shown(on: boolean): void
  now(): number
  later(fn: () => void, ms: number): void
  log(event: string): void
}

export interface UpdateFlow extends UpdateBridge {
  /** Looks for a newer release, unless one was looked for just now or an update is under way. */
  look(): Promise<void>
  /** Squirrel has this version downloaded: only the restart is left. */
  downloaded(version: string): Promise<void>
  /** Squirrel said it couldn't, or Grover is still running: the restart didn't happen. */
  restartFailed(): void
  readonly isShown: () => boolean
  readonly state: () => UpdateState
}

/** one version's notes: `changes` once they came, and how asking for them goes. */
interface Notes {
  changes: string[]
  /** `due`: a request failed and the next one has its time. */
  asking: 'no' | 'now' | 'due' | 'answered'
  failed: number
}

export function createUpdateFlow(deps: UpdateFlowDeps): UpdateFlow {
  let state: UpdateState = { state: 'none' }
  let shown = false
  let looked: number | null = null
  let looking = false
  /** Squirrel's downloaded version: nothing is asked or said about it until a page draws the button. */
  let waiting: string | null = null
  /** Which Squirrel restart this is, so an earlier one's timer never ends a later one. */
  let restarts = 0
  const notes = new Map<string, Notes>()
  const listeners = new Set<(s: UpdateState) => void>()

  const set = (next: UpdateState): UpdateState => {
    state = next
    for (const fn of listeners) fn(next)
    return next
  }
  const install = (): InstallWay | null => {
    const way = deps.way()
    return way?.kind === 'install' ? way : null
  }
  /** Nothing is being installed, so a newer release may change what is offered. */
  const idle = (): boolean => ['none', 'available', 'failed'].includes(state.state)
  const offered = (): string | null => (state.state === 'none' ? null : state.version)

  /** What the offer says it changed, now: the notes may have come since it was made. */
  const offeredChanges = (): string[] => (state.state === 'none' ? [] : state.changes)

  /** asks for a version's notes until the release answers; they join its offer when they come. */
  const askNotes = async (version: string, n: Notes): Promise<void> => {
    if (n.asking !== 'no') return
    n.asking = 'now'
    const changes = await deps.changes(version).catch(() => null)
    if (changes === null) {
      n.asking = 'due'
      deps.later(() => {
        n.asking = 'no'
        if (offered() !== version) notes.delete(version)
        else if (shown) void askNotes(version, n) // else the next page's show() asks
      }, notesRetryMs(++n.failed))
      return
    }
    n.asking = 'answered'
    n.changes = changes
    if (changes.length > 0 && state.state !== 'none' && state.version === version)
      set({ ...state, changes })
  }
  /** A version's notes for a new offer: none if they aren't here soon, so they never hold it up. */
  const notesOf = async (version: string): Promise<string[]> => {
    const n = notes.get(version) ?? { changes: [], asking: 'no', failed: 0 }
    notes.set(version, n)
    if (n.asking !== 'answered')
      await Promise.race([
        askNotes(version, n),
        new Promise<void>((done) => deps.later(done, NOTES_WAIT_MS)),
      ])
    return n.changes
  }

  const look = async (): Promise<void> => {
    const way = install()
    if (!way || !shown || looking || !idle() || !lookNow(looked, deps.now())) return
    looking = true
    looked = deps.now()
    try {
      const failed = way.takeFailure()
      if (failed && isNewer(failed.version, deps.version)) {
        deps.log('update_failed_before')
        const changes = await notesOf(failed.version)
        if (idle()) set({ state: 'failed', ...failed, changes, afterRestart: true })
      }
      const found = await way.latest()
      // Offline says nothing, and what was offered stays.
      if (found === null || !idle()) return
      if (!isNewer(found, deps.version)) {
        // The release was taken back.
        if (state.state !== 'none') set({ state: 'none' })
        return
      }
      if (found === offered()) return
      const changes = await notesOf(found)
      if (!idle()) return
      deps.log('update_found')
      set({ state: 'available', version: found, changes })
    } catch {
      deps.log('update_check_failed')
    } finally {
      looking = false
    }
  }

  const offerDownloaded = async (): Promise<void> => {
    const version = waiting
    if (version === null || !shown || state.state !== 'none') return
    const changes = await notesOf(version)
    if (shown && waiting === version && state.state === 'none')
      set({ state: 'ready', version, changes, newSigner: false })
  }

  const readyNow = () => (shown && state.state === 'ready' ? state : null)

  const restartFailed = (): void => {
    if (state.state !== 'restarting' || deps.way()?.kind !== 'squirrel') return
    const { version, changes } = state
    deps.afterKept()
    deps.log('update_failed_quit')
    set({ state: 'failed', version, changes, why: 'quit', afterRestart: false })
  }

  const start = (): UpdateState => {
    // Squirrel still has the download: trying again is only the restart.
    if (shown && state.state === 'failed' && deps.way()?.kind === 'squirrel')
      return set({
        state: 'ready',
        version: state.version,
        changes: state.changes,
        newSigner: false,
      })
    const way = install()
    if (!way || !shown || (state.state !== 'available' && state.state !== 'failed')) return state
    const { version, changes } = state
    deps.log('update_preparing')
    const first = set({ state: 'preparing', version, changes, step: 'downloading' })
    void way
      .stage(version, (name) => {
        const step = shownStep(name)
        if (state.state === 'preparing' && state.step !== step) set({ ...state, step })
      })
      .catch((): Staged => ({ ok: false, why: 'other' }))
      .then((r) => {
        deps.log(r.ok ? 'update_ready' : `update_failed_${r.why}`)
        const changes = offeredChanges()
        set(
          r.ok
            ? { state: 'ready', version, changes, newSigner: r.newSigner }
            : { state: 'failed', version, changes, why: r.why, afterRestart: false },
        )
      })
    return first
  }

  return {
    look,
    start,
    isShown: () => shown,
    state: () => state,

    show(on) {
      if (on !== shown) {
        shown = on
        deps.shown(on)
      }
      if (on) {
        void look()
        void offerDownloaded().catch(() => deps.log('update_check_failed'))
        const version = offered()
        const n = version === null ? undefined : notes.get(version)
        if (version !== null && n) void askNotes(version, n)
      }
      return state
    },

    async restart({ stopSessions, closeTabs }) {
      const way = deps.way()
      if (!way || !readyNow()) return { answer: 'not_ready' }
      if (!closeTabs && (await deps.tabsOpen())) return { answer: 'tabs' }
      const ready = readyNow() // asked twice, or the page went, while the tabs were looked at
      if (!ready) return { answer: 'not_ready' }
      const running = deps.sessions()
      if (running > 0 && !stopSessions)
        return { answer: 'sessions', running: Math.min(running, 1000) }
      const { version, changes } = ready
      set({ state: 'restarting', version, changes })
      deps.log('update_restarting')
      if (way.kind === 'squirrel') {
        deps.beforeReplace()
        const mine = ++restarts
        deps.later(() => {
          if (mine === restarts) restartFailed()
        }, SQUIRREL_QUIT_MS)
        try {
          way.quitAndInstall()
        } catch {
          restartFailed()
        }
        return { answer: 'restarting' }
      }
      const swap = way.swap(version)
      // Still here when the script gave up: nothing was replaced, or this app never quit.
      void swap.ended.then((why) => {
        way.takeFailure()
        deps.afterKept()
        deps.log(`update_failed_${why}`)
        set({ state: 'failed', version, changes: offeredChanges(), why, afterRestart: false })
      })
      if (await swap.waiting) {
        deps.beforeReplace()
        way.quit()
      }
      return { answer: 'restarting' }
    },

    async downloaded(version) {
      if (!isNewer(version, deps.version)) return
      waiting = version
      await offerDownloaded()
    },

    restartFailed,

    onChange(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },

    dropPage() {
      if (!shown) return
      shown = false
      deps.shown(false)
    },

    opened: () => deps.sayOpened(),
  }
}
