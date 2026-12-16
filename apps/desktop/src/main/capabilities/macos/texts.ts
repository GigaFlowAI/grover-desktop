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
  /** Reads the part's status now. */
  refresh(): Promise<MessagesStatus | null>
  isOn(): boolean
  status(): MessagesStatus | null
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

  const changed = (): void => listeners.forEach((l) => l())
  const keep = (answer: ControlAnswer | null): MessagesStatus | null => {
    const next = answer?.ok ? (answer.status ?? status) : status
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
    d.login.unregisterPart()
    stopPoll?.()
    stopPoll = null
    status = null
    changed()
  }

  /** register → wait → pair_begin → child-pair with the host's token → pair { code }. */
  async function pairPart(host: HostDevice): Promise<EnableResult> {
    let s = await waitForPart()
    // Registered, and still no socket after PART_START_MS: it never started (retrying won't help).
    if (!s) return { ok: false, why: 'part_never_started' }
    await restartIfOld(s)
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
    d.login.registerPart()
    status = null
    changed()
    await waitForPart()
  }

  return {
    async start() {
      on = await d.switch.get()
      if (!on) return
      changed()
      d.login.registerPart() // idempotent: launchd keeps one
      await restartIfOld(await waitForPart())
      poll()
    },

    async enable() {
      const host = d.host()
      if (!host || host.state() === 'unpaired') return { ok: false, why: 'not_signed_in' }
      d.login.registerPart()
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
      // that doesn't answer is started and asked again: unregistering it unforgotten would leave
      // its tokens, and the next enable would find it "already paired".
      let forgot = await d.control.send('forget')
      if (!forgot) {
        d.login.registerPart()
        if (await waitForPart()) forgot = await d.control.send('forget')
      }
      if (!forgot?.ok) {
        d.log('messages_part_forget_failed')
        return { ok: false, why: 'part_not_running' }
      }
      on = false
      await d.switch.set(false)
      stopPart()
      return { ok: true }
    },

    async setPaused(paused) {
      keep(await d.control.send(paused ? 'pause' : 'resume'))
    },
    async showExclusions() {
      // The part's own window: chat names stay in the part.
      await d.control.send('show_exclusions')
    },
    async checkAutomation() {
      keep(await d.control.send('check_automation'))
    },

    refresh,
    isOn: () => on,
    status: () => status,
    onChange(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    // the app quitting leaves the part registered and running (no forget).
    stop() {
      stopPoll?.()
      stopPoll = null
      listeners.clear()
    },
  }
}
