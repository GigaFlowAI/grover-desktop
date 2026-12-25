import {
  TEXTS_VENDOR,
  type ControlAnswer,
  type ControlError,
  type MessagesStatus,
} from '@grover/device-protocol'
import type { Log } from '../../compose'
import type { HostDevice } from '../types'
import type { ControlClient } from './control'
import type { LoginItems } from './login-item'

// texts on this Mac, from the browser part's side.
//
//   enable:  register the part ─► wait for its socket ─► pair_begin (challenge only) ─►
//            POST child-pair (the host's token) ─► pair { code } ─► the part previews, confirms, redeems
//   disable: forget (answered) ─► unregister     (Turn off texts, Disconnect)
//   start:   texts on? register again; the part on another version (an app update) ─► restart it
//   quit:    nothing: the part is launchd's and keeps working while the app is closed
//
// Every answer is the part's state and permissions; no message, chat or name ever comes here.

/** How long `enable` waits for a newly registered part to listen. */
export const PART_START_MS = 15_000
/** How often the part's status is read while texts are on (a grant or a revoke shows up). */
export const STATUS_POLL_MS = 30_000
/** How often a part that stays silent is unregistered and registered again before it has failed. */
export const PART_REREGISTERS = 2
/** Between the two, so macOS has dropped the old registration. */
export const REREGISTER_GAP_MS = 1_000

export type EnableResult =
  | { readonly ok: true }
  | {
      readonly ok: false
      readonly why:
        'not_signed_in' | 'part_not_running' | 'part_never_started' | 'no_code' | ControlError
    }

/** Where "texts are on" is kept (a small file in the app's user data). */
export interface TextsSwitch {
  get(): Promise<boolean>
  set(on: boolean): Promise<void>
  /** The server ended the part's device while it couldn't be asked to forget: it still must. */
  forgetOwed(): Promise<boolean>
  setForgetOwed(owed: boolean): Promise<void>
}

export interface TextsDeps {
  readonly control: ControlClient
  readonly login: LoginItems
  readonly host: () => HostDevice | null
  readonly switch: TextsSwitch
  readonly appVersion: string
  readonly log: Log
  readonly sleep?: (ms: number) => Promise<void>
  readonly now?: () => number
  readonly startMs?: number
  readonly pollMs?: number
  readonly setInterval?: (fn: () => void, ms: number) => () => void
}

export interface Texts {
  start(): Promise<void>
  enable(): Promise<EnableResult>
  disable(): Promise<EnableResult>
  setPaused(paused: boolean): Promise<void>
  showExclusions(): Promise<void>
  checkAutomation(): Promise<void>
  /** The app's bundle is about to be replaced: the part is unregistered, texts stay on. */
  suspend(): void
  /** Texts are on and the part didn't answer, however often it was registered again. */
  hasFailed(): boolean
  /** Reads the part's status now. */
  refresh(): Promise<MessagesStatus | null>
  isOn(): boolean
  status(): MessagesStatus | null
  /** the part on the socket is one the app won't talk to (its signature doesn't match). */
  untrusted(): boolean
  onChange(fn: () => void): () => void
  stop(): void
}

const sameStatus = (a: MessagesStatus | null, b: MessagesStatus | null): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

export function createTexts(d: TextsDeps): Texts {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = d.now ?? Date.now
  const every =
    d.setInterval ??
    ((fn: () => void, ms: number) => {
      const t = setInterval(fn, ms)
      t.unref()
      return () => clearInterval(t)
    })
  const listeners = new Set<() => void>()
  let on = false
  let status: MessagesStatus | null = null
  let stopPoll: (() => void) | null = null
  let failed = false
  let epoch = 0
  let bringing: Promise<MessagesStatus | null> | null = null

  const changed = (): void => listeners.forEach((l) => l())
  const keep = (answer: ControlAnswer | null): MessagesStatus | null => {
    const next = answer?.ok ? (answer.status ?? status) : status
    if (next) setFailed(false)
    if (!sameStatus(next, status)) {
      status = next
      changed()
    }
    return next
  }
  const refresh = async (): Promise<MessagesStatus | null> => {
    const a = await d.control.send('status')
    if (!a) {
      if (status !== null) {
        status = null // the part is not answering: its permissions are unknown again
        changed()
      }
      return null
    }
    return keep(a)
  }

  function setFailed(next: boolean): void {
    if (failed === next) return
    failed = next
    changed()
  }

  /**
   * Registers the part and waits for it. One that stays silent is unregistered and registered
   * again: after the app's bundle is replaced macOS keeps the old registration, which fails to
   * spawn, and registering a registered item does nothing. After PART_REREGISTERS it has failed.
   * One bring-up at a time; `stopPart` and `suspend` end it.
   */
  function bringUp(): Promise<MessagesStatus | null> {
    if (bringing) return bringing
    const mine = epoch
    const run = async (): Promise<MessagesStatus | null> => {
      setFailed(false)
      d.login.registerPart()
      let s = await waitForPart()
      for (let attempt = 1; !s && attempt <= PART_REREGISTERS && mine === epoch; attempt++) {
        d.log('messages_part_reregister', { attempt })
        d.login.unregisterPart()
        await d.login.clearPart()
        await sleep(REREGISTER_GAP_MS)
        if (mine !== epoch) return null
        d.login.registerPart()
        s = await waitForPart()
      }
      if (mine !== epoch) return null
      if (!s) d.log('messages_part_failed')
      setFailed(!s)
      return s
    }
    const p = run().finally(() => {
      if (bringing === p) bringing = null
    })
    bringing = p
    return p
  }

  /** Waits for a just-registered part to answer `status`. */
  async function waitForPart(): Promise<MessagesStatus | null> {
    const until = now() + (d.startMs ?? PART_START_MS)
    for (;;) {
      const s = await refresh()
      if (s || now() >= until) return s
      await sleep(500)
    }
  }

  function poll(): void {
    stopPoll ??= every(() => void refresh(), d.pollMs ?? STATUS_POLL_MS)
  }

  /** Unregisters the part and forgets its status (launchd stops it). */
  function stopPart(): void {
    epoch++
    bringing = null
    failed = false
    d.login.unregisterPart()
    stopPoll?.()
    stopPoll = null
    status = null
    changed()
  }

  /** Tells the part to drop tokens the server already ended, before it is used again. */
  async function forgetOwed(): Promise<boolean> {
    if (!(await d.switch.forgetOwed())) return true
    const forgot = await d.control.send('forget')
    if (!forgot?.ok) return false
    keep(forgot)
    await d.switch.setForgetOwed(false)
    await refresh()
    return true
  }

  /** register → wait → pair_begin → child-pair with the host's token → pair { code }. */
  async function pairPart(host: HostDevice): Promise<EnableResult> {
    let s = await bringUp()
    // Registered again and again, and still no socket: it never started.
    if (!s) return { ok: false, why: 'part_never_started' }
    await restartIfOld(s)
    if (!(await forgetOwed())) return { ok: false, why: 'part_not_running' }
    s = status
    // Already paired (texts were on before, or another enable got there first): nothing to ask.
    if (s && s.state !== 'unpaired' && s.state !== 'ended') return { ok: true }
    const begun = await d.control.send('pair_begin')
    if (!begun) return { ok: false, why: 'part_not_running' }
    if (!begun.ok) return { ok: false, why: begun.error }
    if (!begun.challenge) return { ok: false, why: 'pair_not_begun' }
    const code = await host.childPair(TEXTS_VENDOR, begun.challenge)
    if (!code.ok) return { ok: false, why: 'no_code' }
    // The part previews the code, shows its own dialog, and redeems it itself.
    const paired = await d.control.pair(code.code)
    keep(paired)
    if (!paired) return { ok: false, why: 'part_not_running' }
    return paired.ok ? { ok: true } : { ok: false, why: paired.error }
  }

  /** a part on another version is restarted (unregister, register). */
  async function restartIfOld(s: MessagesStatus | null): Promise<void> {
    if (!s || s.version === d.appVersion) return
    d.log('messages_part_restart')
    d.login.unregisterPart()
    status = null
    changed()
    await bringUp()
  }

  return {
    async start() {
      on = await d.switch.get()
      if (!on) return
      changed()
      poll()
      await restartIfOld(await bringUp())
    },

    async enable() {
      const host = d.host()
      if (!host || host.state() === 'unpaired') return { ok: false, why: 'not_signed_in' }
      poll()
      const result = await pairPart(host)
      if (result.ok) {
        // Texts are on only once the part is paired: a declined or failed pairing leaves them off.
        on = true
        await d.switch.set(true)
        changed()
      } else if (!on) {
        stopPart()
      }
      return result
    },

    async disable() {
      // Forget first (the part drops its tokens and stops its core), then launchd stops it. A part
      // that doesn't answer is brought up and asked again (unless that just failed). One that still
      // can't be asked has its device ended at the server with the host's token, so what it holds
      // opens nothing, and it is told to forget before it is ever used again. With neither, texts
      // stay on: unregistering it then would leave working tokens behind.
      let forgot = await d.control.send('forget')
      if (!forgot && !failed && (await bringUp())) forgot = await d.control.send('forget')
      if (forgot?.ok) {
        await d.switch.setForgetOwed(false)
      } else {
        if (!(await d.host()?.childEnd(TEXTS_VENDOR))) {
          d.log('messages_part_forget_failed')
          return { ok: false, why: 'part_not_running' }
        }
        d.log('messages_part_ended_by_server')
        await d.switch.setForgetOwed(true)
      }
      on = false
      await d.switch.set(false)
      stopPart()
      return { ok: true }
    },

    suspend() {
      if (!on) return
      epoch++
      bringing = null
      d.login.unregisterPart()
      void d.login.clearPart()
      stopPoll?.()
      stopPoll = null
      status = null
    },

    async setPaused(paused) {
      keep(await d.control.send(paused ? 'pause' : 'resume'))
    },
    async showExclusions() {
      // The part's own window: chat names stay in the part.
      await d.control.send('show_exclusions')
    },
    async checkAutomation() {
      const answer = await d.control.send('check_automation')
      // The part logs why macOS refused (messages.log); here, that the ask never reached it.
      if (!answer?.ok)
        d.log('messages_automation_ask_failed', { why: answer ? answer.error : 'no_answer' })
      keep(answer)
    },

    refresh,
    isOn: () => on,
    hasFailed: () => failed,
    status: () => status,
    untrusted: () => d.control.untrusted(),
    onChange(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    // the app quitting leaves the part registered and running (no forget).
    stop() {
      epoch++
      stopPoll?.()
      stopPoll = null
      listeners.clear()
    },
  }
}
