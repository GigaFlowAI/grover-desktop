import { z } from 'zod'

type Unsubscribe = () => void

// ── update@1 ──
// A newer Mac release, as the main process found it, and the two things a page may say about it:
// "update now" and "restart now". No call takes a version, an address, a path or a command: the
// main process decides those from its own constants and its own check. The words are the page's
// Imports only zod.

export const updateVersionSchema = z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/)

/** What changed, in plain words: text to show as text, never as markup. */
export const UPDATE_CHANGES_MAX = 12
export const UPDATE_CHANGE_CHARS_MAX = 200
export const updateChangesSchema = z
  .array(z.string().min(1).max(UPDATE_CHANGE_CHARS_MAX))
  .max(UPDATE_CHANGES_MAX)

/** What the app is doing while it gets the update ready; Grover keeps running. */
export const UPDATE_STEPS = ['downloading', 'checking', 'signing'] as const
export const updateStepSchema = z.enum(UPDATE_STEPS)
export type UpdateStep = z.infer<typeof updateStepSchema>

/** Why an update didn't happen. In every case the version that was running still works. */
export const UPDATE_FAILURES = [
  'download', // offline, or the release's files didn't arrive
  'checksum', // the download doesn't match the release's checksum
  'contents', // it isn't the Grover release it says it is
  'signer', // it isn't signed by who the installed app needs
  'signing', // this Mac's certificate: the password or keychain prompt was closed
  'folder', // the Applications folder can't be written
  'copy', // no room, or the copy failed
  'busy', // another update is running
  'quit', // Grover didn't finish quitting
  'swap', // macOS didn't let the app be replaced
  'open', // the new version didn't open; the old one is back
  'other',
] as const
export const updateFailureSchema = z.enum(UPDATE_FAILURES)
export type UpdateFailure = z.infer<typeof updateFailureSchema>

const offer = { version: updateVersionSchema, changes: updateChangesSchema }

export const updateStateSchema = z.discriminatedUnion('state', [
  /** Nothing newer, or this app can't update itself. */
  z.strictObject({ state: z.literal('none') }),
  z.strictObject({ state: z.literal('available'), ...offer }),
  z.strictObject({ state: z.literal('preparing'), ...offer, step: updateStepSchema }),
  /** Downloaded and checked; only a restart is left. */
  z.strictObject({
    state: z.literal('ready'),
    ...offer,
    /** The first Apple-signed version: macOS asks for its permissions again after it. */
    newSigner: z.boolean(),
  }),
  z.strictObject({ state: z.literal('restarting'), ...offer }),
  z.strictObject({
    state: z.literal('failed'),
    ...offer,
    why: updateFailureSchema,
    /** It failed after Grover quit, so the person has not been told yet. */
    afterRestart: z.boolean(),
  }),
])
export type UpdateState = z.infer<typeof updateStateSchema>

export const updateShowArgsSchema = z.strictObject({ on: z.boolean() })
export const updateRestartArgsSchema = z.strictObject({
  stopSessions: z.boolean(),
  closeTabs: z.boolean(),
})

/**
 * Nothing happened for two of these. `tabs`: a page is open in one of Grover's own tabs, on screen or
 * not, in any chat, and `closeTabs` was false. `sessions`: agent sessions run on this Mac and
 * `stopSessions` was false.
 */
export const updateRestartedSchema = z.discriminatedUnion('answer', [
  z.strictObject({ answer: z.literal('restarting') }),
  z.strictObject({ answer: z.literal('tabs') }),
  z.strictObject({ answer: z.literal('sessions'), running: z.number().int().min(1).max(1000) }),
  z.strictObject({ answer: z.literal('not_ready') }),
])
export type UpdateRestarted = z.infer<typeof updateRestartedSchema>

/**
 * 'update@1'. `show(true)` says this page draws the update button: from then on (until
 * `show(false)`, a navigation or a crash) the app looks for new releases and tells the page, and
 * asks nothing itself. `start` gets the update ready while Grover runs. `restart` installs it:
 * Grover quits and opens again. The capability is listed everywhere; an app that can't update
 * itself (not a Mac release in Applications) answers `none` for good.
 */
export interface UpdateApi {
  show(on: boolean): Promise<UpdateState>
  start(): Promise<UpdateState>
  restart(o: { stopSessions: boolean; closeTabs: boolean }): Promise<UpdateRestarted>
  onChange(fn: (state: UpdateState) => void): Unsubscribe
}
