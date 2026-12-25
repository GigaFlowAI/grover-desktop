import { z } from 'zod'
import {
  UPDATE_CHANGES_MAX,
  updateChangesSchema,
  updateVersionSchema,
  type UpdateFailure,
  type UpdateStep,
} from '../../contracts/update'
import type { UpdateFacts } from './updates.rules'
import { compareVersions } from '../shell/update.rules'

// which release is newer, what it changed,
// and what the updater script says. Pure: release-net.ts asks, update-run.ts runs the script.

/** The public repository's releases: the only place an update comes from. */
export const RELEASES = 'https://github.com/GigaFlowAI/grover-desktop/releases'

/** What a release changed, beside its zip (scripts/whats-new.cjs writes it). */
export const WHATS_NEW = 'whats-new.json'
/** A bigger file isn't one of ours. */
export const WHATS_NEW_BYTES_MAX = 16_384

/** how often the app looks, and the least time between two looks (a focus brings one). */
export const RELEASE_CHECK_MS = 5 * 60_000
export const RELEASE_CHECK_GAP_MS = 60_000

export const lookNow = (last: number | null, now: number): boolean =>
  last === null || now < last || now - last >= RELEASE_CHECK_GAP_MS

/**
 * The version in the address `releases/latest` redirects to (`…/releases/tag/v1.2.3`), or null for
 * anything else: another repository, a sign-in page, a tag that isn't a version.
 */
export function versionOfLatest(location: string | null, releases: string): string | null {
  const prefix = `${releases}/tag/v`
  if (!location?.startsWith(prefix)) return null
  const v = updateVersionSchema.safeParse(location.slice(prefix.length))
  return v.success ? v.data : null
}

/** Strictly newer: the same version and an older one are never offered. */
export const isNewer = (found: string | null, running: string): found is string =>
  found !== null &&
  updateVersionSchema.safeParse(found).success &&
  updateVersionSchema.safeParse(running).success &&
  compareVersions(found, running) > 0

const whatsNewSchema = z.object({ version: updateVersionSchema, changes: updateChangesSchema })

/** that release's changes, or none (the page then says it in general words). */
export function changesOf(text: string | null, version: string): string[] {
  if (!text) return []
  try {
    const p = whatsNewSchema.safeParse(JSON.parse(text))
    if (!p.success || p.data.version !== version) return []
    // One line of plain text each: control characters (and what turns text around) are dropped.
    return p.data.changes
      .map((c) => c.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim())
      .filter((c) => c !== '')
      .slice(0, UPDATE_CHANGES_MAX)
  } catch {
    return []
  }
}

/**
 * did the release page answer about the notes for good? 200 has them and 404 says there are
 * none (a release is published with all its files). Anything else may answer the next time.
 */
export const notesAnswered = (status: number): boolean => status === 200 || status === 404

/** how long an offer waits for its notes; they join it when they come later. */
export const NOTES_WAIT_MS = 3_000

/** how long after the nth failed request in a row the notes are asked for again. */
const NOTES_RETRY_MS = [5_000, 15_000, 60_000] as const
export const notesRetryMs = (failed: number): number =>
  NOTES_RETRY_MS[failed - 1] ?? RELEASE_CHECK_MS

/** The version in a Squirrel release's name (`Grover v1.2.3`), or null. */
export function versionInName(name: string): string | null {
  const m = /^Grover v(\d{1,6}\.\d{1,6}\.\d{1,6})$/.exec(name)
  return m?.[1] ?? null
}

/**
 * may this app install a release that Apple didn't sign? Only a packaged Mac release that
 * Apple didn't sign either, named Grover.app in an Applications folder. (install.sh refuses the
 * rest again: this only decides whether to offer it.)
 */
export const canInstall = (f: UpdateFacts, bundle: string): boolean =>
  f.platform === 'macos' &&
  f.flavour === 'release' &&
  f.packaged &&
  f.settings === null &&
  f.signedTeam === null &&
  f.inApplications &&
  /^\/.*\/Grover\.app$/.test(bundle)

/** A line update.sh prints, or null for one it never does. */
export type ScriptLine =
  | { readonly kind: 'step'; readonly name: string }
  | { readonly kind: 'ready'; readonly newSigner: boolean }
  | { readonly kind: 'failed'; readonly why: UpdateFailure }

const FAILED: Readonly<Record<string, UpdateFailure>> = {
  download: 'download',
  checksum: 'checksum',
  contents: 'contents',
  signer: 'signer',
  signing: 'signing',
  folder: 'folder',
  copy: 'copy',
  busy: 'busy',
  quit: 'quit',
  swap: 'swap',
  open: 'open',
}
const failure = (step: string): UpdateFailure =>
  Object.hasOwn(FAILED, step) ? (FAILED[step] ?? 'other') : 'other'

export function scriptLine(line: string): ScriptLine | null {
  const m = /^(step|ready|failed) ([a-z]{1,20})$/.exec(line)
  if (!m) return null
  const word = m[2] ?? ''
  if (m[1] === 'step') return { kind: 'step', name: word }
  if (m[1] === 'failed') return { kind: 'failed', why: failure(word) }
  return word === 'same' || word === 'new' ? { kind: 'ready', newSigner: word === 'new' } : null
}

/** What the page shows for a step of the script. */
export const shownStep = (name: string): UpdateStep =>
  name === 'download' || name === 'busy'
    ? 'downloading'
    : name === 'signing'
      ? 'signing'
      : 'checking'

/** The script's last word on a swap (`<state>/result`); null when it went well or says nothing. */
export function failedSwap(
  text: string | null,
): { readonly why: UpdateFailure; readonly version: string } | null {
  const m = /^failed ([a-z]{1,20}) (\d{1,6}\.\d{1,6}\.\d{1,6})\n?$/.exec(text ?? '')
  return m ? { why: failure(m[1] ?? ''), version: m[2] ?? '' } : null
}
