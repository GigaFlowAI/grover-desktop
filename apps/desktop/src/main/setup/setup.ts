import { randomBytes } from 'node:crypto'
import {
  DESKTOP_CONNECT_PATH,
  SETUP_POLL_MS,
  pairLinkHostOk,
  setupStatusSchema,
  textsSetupStatusSchema,
  type SetupDragItem,
  type SetupPane,
  type SetupResult,
  type SetupStatus,
  type TextsSetupStatus,
} from '@grover/device-protocol'
import type { DeviceStatus } from '../../contracts/bridge'
import type { Log } from '../compose'
import type { PairResult } from '../device/pairing'

// what `setup@1` does, with no Electron. The bridge
// (`shell/bridge-handlers.ts`) checks the caller and parses; this answers. The texts part comes from
// the capability registry: with no provider that brings texts, `texts` is null and status
// has no `texts` key. Nothing here reads the platform.

/** What setup needs of the device channel: its state, its name and its pairing. */
export interface SetupDevice {
  status(): DeviceStatus
  readonly name: string
  pair(link: string): Promise<PairResult>
}

/** What a capability provider brings to setup (the macOS one: texts, the panes, the drag tile). */
export interface TextsSetup {
  status(): Promise<TextsSetupStatus>
  enable(): Promise<SetupResult>
  disable(): Promise<void>
  pause(on: boolean): Promise<void>
  showExclusions(): Promise<void>
  checkAutomation(): Promise<void>
  openSettings(pane: SetupPane): Promise<void>
  startDrag(item: SetupDragItem): Promise<SetupResult>
}

export interface SetupPort {
  status(): Promise<SetupStatus>
  pair(link: string): Promise<SetupResult>
  /** A `grover://pair` link the OS handed the app: taken only after `signIn()`, once. */
  pairFromLink(link: string): Promise<SetupResult>
  signIn(): Promise<void>
  /** Null where no loaded provider brings texts, or before the registry has started. */
  readonly texts: TextsSetup | null
}

export interface SetupDeps {
  /** The Grover origin this build talks to; its host is the only pair host. */
  readonly origin: string
  /** Null until the device channel is up (it registers after the shell). */
  device(): SetupDevice | null
  /** The registry's texts calls; null where none loaded (it registers after the shell). */
  texts(): TextsSetup | null
  /** The person's own browser. */
  openExternal(url: string): Promise<void>
  readonly log: Log
  readonly now?: () => number
  /** The sign-in's one-use `state` nonce (random by default). */
  readonly nonce?: () => string
}

const UNKNOWN_TEXTS: TextsSetupStatus = {
  state: 'starting',
  paused: false,
  permissions: { full_disk_access: 'unknown', automation_messages: 'unknown' },
  background: 'unknown',
  extraGrant: false,
}

function stateOf(link: string): string | null {
  try {
    return new URL(link).searchParams.get('state')
  } catch {
    return null
  }
}

/** How long a sign-in started in the browser may come back as a `grover://pair` link. */
export const SIGN_IN_WINDOW_MS = 10 * 60_000

export function createSetup(d: SetupDeps): SetupPort {
  const now = d.now ?? Date.now
  const host = new URL(d.origin).host
  const nonce = d.nonce ?? (() => randomBytes(24).toString('base64url'))
  let cached: { at: number; status: SetupStatus } | null = null
  // Bumped by every change, so a status read that started before it is never cached after it.
  let generation = 0
  let signIn: { at: number; state: string } | null = null
  const fresh = (): void => {
    cached = null
    generation++
  }

  const pair = async (link: string): Promise<SetupResult> => {
    if (!pairLinkHostOk(link, host)) {
      d.log('setup_pair_wrong_host')
      return { ok: false, why: 'wrong_host' }
    }
    const device = d.device()
    if (!device) return { ok: false, why: 'failed' }
    const r = await after(() => device.pair(link))()
    return r.ok ? { ok: true } : { ok: false, why: r.why }
  }

  // Every call that changes something makes the next status a fresh one.
  function after<A extends unknown[], R>(fn: (...a: A) => Promise<R>) {
    return async (...a: A): Promise<R> => {
      try {
        return await fn(...a)
      } finally {
        fresh()
      }
    }
  }
  const wrap = (t: TextsSetup): TextsSetup => ({
    status: () => t.status(),
    enable: after(() => t.enable()),
    disable: after(() => t.disable()),
    pause: after((on: boolean) => t.pause(on)),
    showExclusions: () => t.showExclusions(),
    checkAutomation: after(() => t.checkAutomation()),
    openSettings: (pane: SetupPane) => t.openSettings(pane),
    startDrag: (item: SetupDragItem) => t.startDrag(item),
  })
  let wrapped: { readonly from: TextsSetup; readonly to: TextsSetup } | null = null
  const textsNow = (): TextsSetup | null => {
    const t = d.texts()
    if (!t) return null
    if (wrapped?.from !== t) wrapped = { from: t, to: wrap(t) }
    return wrapped.to
  }

  return {
    async status() {
      const at = now()
      // a page polls at most every 2 s; a faster call is answered from the last answer.
      if (cached && at - cached.at < SETUP_POLL_MS) return cached.status
      const gen = generation
      const device = d.device()
      const s = device?.status() ?? { paired: false, connected: false }
      let ts: TextsSetupStatus | undefined
      const texts = textsNow()
      if (texts) {
        // only the known fields leave, whatever the provider holds.
        // A part that fails to answer (its socket timing out) leaves `paired` readable.
        const raw = await texts.status().catch(() => {
          d.log('setup_texts_status_failed')
          return null
        })
        ts = textsSetupStatusSchema.parse(
          raw === null
            ? UNKNOWN_TEXTS
            : {
                state: raw.state,
                paused: raw.paused,
                permissions: {
                  full_disk_access: raw.permissions.full_disk_access,
                  automation_messages: raw.permissions.automation_messages,
                },
                background: raw.background,
                extraGrant: raw.extraGrant,
                ...(raw.problem ? { problem: raw.problem } : {}),
              },
        )
      }
      const status = setupStatusSchema.parse({
        paired: s.paired,
        ...(s.paired && device ? { deviceName: device.name } : {}),
        ...(ts ? { texts: ts } : {}),
      })
      if (gen === generation) cached = { at, status }
      return status
    },
    pair,
    async pairFromLink(link) {
      // A link from the OS could come from any page: only the sign-in this app started may pair.
      // It must carry the `state` this app's own `signIn()` made, within 10 minutes, once.
      const pending = signIn
      if (
        pending === null ||
        now() - pending.at > SIGN_IN_WINDOW_MS ||
        stateOf(link) !== pending.state
      ) {
        d.log('setup_pair_unsolicited')
        return { ok: false, why: 'refused' }
      }
      signIn = null // before the await: a second link arriving meanwhile is refused
      const r = await pair(link)
      if (!r.ok && r.why === 'wrong_host') signIn = pending
      return r
    },
    async signIn() {
      const state = nonce()
      signIn = { at: now(), state }
      d.log('setup_sign_in')
      await d.openExternal(
        `${d.origin}${DESKTOP_CONNECT_PATH}?${new URLSearchParams({ state }).toString()}`,
      )
    },
    get texts() {
      return textsNow()
    },
  }
}
