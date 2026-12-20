import { z } from 'zod'

type Unsubscribe = () => void

// ── screen@1 ──
// The desktop lends the page one display's pixels and nothing more: macOS's Screen Recording
// state, the display list, arming the page's next `getDisplayMedia` for one display, and hiding
// Grover's windows from it. No words, no product rule: who may share, the confirm, the
// indicator and every stop are the page's. Imports only zod.

/** At most this many displays are listed. */
export const SCREEN_DISPLAYS_MAX = 8
/** An arm answers one `getDisplayMedia` within this long, then lapses. */
export const SCREEN_ARM_MS = 10_000
/** At most this many of Grover's window rectangles are answered. */
export const SCREEN_WINDOWS_MAX = 64

/** A display's id as Electron numbers it, as a string. */
export const screenDisplayIdSchema = z.string().regex(/^\d{1,20}$/)

/** macOS's Screen Recording state for this app. */
export const SCREEN_STATUSES = ['granted', 'denied', 'not-asked'] as const
export const screenStatusSchema = z.enum(SCREEN_STATUSES)
export type ScreenStatus = z.infer<typeof screenStatusSchema>

/** One display: its id, macOS's name for it, whether it has the menu bar, its size in points. */
export const screenDisplaySchema = z.strictObject({
  id: screenDisplayIdSchema,
  name: z.string().max(200),
  primary: z.boolean(),
  width: z.number().int().min(0).max(100_000),
  height: z.number().int().min(0).max(100_000),
})
export type ScreenDisplay = z.infer<typeof screenDisplaySchema>

/** What `arm` answers: armed, the display is gone, or Screen Recording is denied. */
export const SCREEN_ARMED = ['armed', 'unknown', 'denied'] as const
export const screenArmedSchema = z.enum(SCREEN_ARMED)
export type ScreenArmed = z.infer<typeof screenArmedSchema>

/** Why a track ended outside the page. */
export const SCREEN_ENDED = ['permission', 'display', 'account'] as const
export const screenEndedSchema = z.enum(SCREEN_ENDED)
export type ScreenEnded = z.infer<typeof screenEndedSchema>

/** A Grover window's rectangle on a display, in points from the display's top left. */
export const screenRectSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(0),
  height: z.number().finite().min(0),
})
export type ScreenRect = z.infer<typeof screenRectSchema>

/** The channels' arguments. */
export const screenIdArgsSchema = z.strictObject({ id: screenDisplayIdSchema })

/**
 * 'screen@1' (bridge 2.2.0): one display of this computer for the page's own
 * `getDisplayMedia`. `status` reads macOS's preflight and the desktop's own `screenAsked` mark.
 * `displays` lists the displays with no prompt. `arm` makes the next `getDisplayMedia` from this
 * page answer with display `id` (once, within SCREEN_ARM_MS) and hides Grover's windows from
 * capture before it resolves `armed`; an unarmed `getDisplayMedia` is refused. `ownWindows` names
 * Grover's window rectangles on a display, for the masking fallback only. `release` is the page
 * saying it stopped its track, or gave up before capturing: it lapses a
 * waiting arm, drops a capture still being looked up, forgets the live track and lifts content
 * protection; it is idempotent and no `onEnded` follows. `onEnded` hears a track that ended
 * outside the page: the permission revoked, the display removed, or an account change or sign-out
 * (which also ends a waiting arm or a capture in flight, so a start in progress hears it too).
 * The capability is listed on every platform; off macOS every call answers `unsupported` (as
 * `pty@1` does where no PTY host loaded), so the page reads `status()` before it offers a share.
 */
export interface ScreenApi {
  status(): Promise<ScreenStatus>
  displays(): Promise<readonly ScreenDisplay[]>
  arm(id: string): Promise<ScreenArmed>
  ownWindows(id: string): Promise<readonly ScreenRect[]>
  release(): Promise<void>
  onEnded(fn: (why: ScreenEnded) => void): Unsubscribe
}
