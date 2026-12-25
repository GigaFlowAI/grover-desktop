import { z } from 'zod'
import type { Platform } from '@grover/device-protocol'
import { identityHeaders } from '../user-agent'

// when the app updates itself, and what it asks.
// Updates come from Electron's own autoUpdater (Squirrel.Mac), from the feed the sign job
// sealed into the app (`Contents/Resources/update.json`). Pure: updates.ts reads the facts.

/** at launch, then every 6 hours. */
export const UPDATE_CHECK_MS = 6 * 3_600_000

/**
 * how long a downloaded update waits for a page that draws the update button before the
 * native dialog asks: longer than a page takes to load, or to load again.
 */
export const UNSHOWN_ASK_MS = 60_000

/** What the sign job writes (scripts/sign-release.cjs `updateJson`). */
const updateSettingsSchema = z.object({
  feed: z.string().regex(/^https:\/\/[^\s"]+$/),
  team: z.string().regex(/^[A-Z0-9]{10}$/),
})
export type UpdateSettings = z.infer<typeof updateSettingsSchema>

/** `update.json`'s text, or null when it is absent, unreadable or not what the sign job writes. */
export function parseUpdateSettings(text: string | null): UpdateSettings | null {
  if (!text) return null
  try {
    const p = updateSettingsSchema.safeParse(JSON.parse(text))
    return p.success ? p.data : null
  } catch {
    return null
  }
}

/** The Apple team in `codesign -dv` output; null for ad hoc or self-signed ("not set"). */
export function teamOfSignature(display: string): string | null {
  const m = /^TeamIdentifier=([A-Z0-9]{10})\s*$/m.exec(display)
  return m?.[1] ?? null
}

export interface UpdateFacts {
  readonly platform: Platform
  readonly flavour: 'release' | 'dev'
  readonly packaged: boolean
  readonly settings: UpdateSettings | null
  /** The running app's own signature's team (codesign), or null. */
  readonly signedTeam: string | null
  readonly inApplications: boolean
}

export type UpdatesOff =
  | 'not_mac'
  | 'dev_build'
  | 'not_packaged'
  | 'no_feed'
  | 'not_signed'
  | 'other_team'
  | 'not_in_applications'

export type UpdateDecision =
  { readonly on: true; readonly feed: string } | { readonly on: false; readonly why: UpdatesOff }

/**
 * updates only for a signed release: a packaged release-flavour app on macOS, with the
 * feed the sign job sealed into it, signed by the team that feed names, running from an
 * Applications folder (Squirrel replaces the bundle where it is; from the dmg it can't).
 */
export function updatesDecision(f: UpdateFacts): UpdateDecision {
  if (f.platform !== 'macos') return { on: false, why: 'not_mac' }
  if (f.flavour !== 'release') return { on: false, why: 'dev_build' }
  if (!f.packaged) return { on: false, why: 'not_packaged' }
  if (!f.settings) return { on: false, why: 'no_feed' }
  if (!f.signedTeam) return { on: false, why: 'not_signed' }
  if (f.signedTeam !== f.settings.team) return { on: false, why: 'other_team' }
  if (!f.inApplications) return { on: false, why: 'not_in_applications' }
  return { on: true, feed: f.settings.feed }
}

/**
 * a signed release opened outside Applications (from the dmg, or Downloads) offers once
 * to move itself there, where it can update.
 */
export const offerMove = (f: UpdateFacts, askedBefore: boolean): boolean =>
  !askedBefore && updatesDecision({ ...f, inApplications: true }).on && !f.inApplications

/**
 * what Squirrel is pointed at: the feed, read as JSON, asked with the desktop's own name
 * (`user-agent.ts`), as every other request the desktop makes.
 */
export function feedRequest(
  feed: string,
  userAgent: string,
): { url: string; serverType: 'json'; headers: Record<string, string> } {
  return { url: feed, serverType: 'json', headers: identityHeaders(userAgent) }
}

/** the words. */
export const UPDATE_WORDS = {
  restartTitle: 'A new version of Grover is ready',
  restartMessage: (name: string | null): string =>
    `${name ?? 'The update'} is downloaded. Restart Grover to update?`,
  restartDetail:
    'Grover closes and opens again. If you choose Later, Grover updates the next time it opens.',
  restartNow: 'Restart Now',
  later: 'Later',
  moveTitle: 'Move Grover to Applications?',
  moveMessage:
    'Grover is running from outside your Applications folder. Move it there so it can keep itself up to date.',
  move: 'Move to Applications',
  notNow: 'Not Now',
} as const

/** the restart dialog's buttons, the default first; Later is the cancel button. */
export const RESTART_BUTTONS = [UPDATE_WORDS.restartNow, UPDATE_WORDS.later] as const
export const MOVE_BUTTONS = [UPDATE_WORDS.move, UPDATE_WORDS.notNow] as const

/** only the first button (index 0) acts; anything else is Later or Not Now. */
export const choseFirst = (response: number): boolean => response === 0
