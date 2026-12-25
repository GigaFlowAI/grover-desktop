import { z } from 'zod'
import { TEXTS_VENDOR, capabilitiesRunBy, CAPABILITIES, type CapabilityId } from './capabilities'
import { PERMISSION_STATES, type Permission, type Platform } from './os'

// the shapes of the desktop bridge's
// `setup@1`, the part of `window.groverDesktop` the first-run pages call for what only the computer
// knows. Public, so the Grover platform's pages and the desktop app read one contract. The steps
// come from the capability catalog: each OS permission a capability needs is one step, in catalog
// order. "Grover" is the only name any word here gives the app.

/** The bridge capability these methods belong to (a minor addition to bridge 1.x). */
export const SETUP_CAPABILITY = 'setup@1'

/** a setup page asks for `status()` at most this often; the desktop answers faster calls from its last answer. */
export const SETUP_POLL_MS = 2_000

/** The page the first run opens in the app's main view. */
export const DESKTOP_START_PATH = '/desktop/start'
/**
 * The page `signIn()` opens in the person's own browser (`?state=<nonce>`), where they approve this
 * computer; the `grover://pair` link it opens must carry that `state` back, or the app refuses it.
 */
export const DESKTOP_CONNECT_PATH = '/desktop/connect'

/**
 * the computers the one published download of the Grover desktop app runs on. The
 * first release is the Mac build only, so only a Mac browser is offered it; a build for another
 * computer adds its platform here with its download.
 */
export const DESKTOP_DOWNLOAD_PLATFORMS: readonly Platform[] = ['macos']

/**
 * the System Settings panes `openSettings` opens. A fixed list: never a URL from the page.
 * `screen_recording`: Screen Recording, for `screen@1`'s W6.
 */
export const SETUP_PANES = [
  'full_disk_access',
  'automation',
  'login_items',
  'screen_recording',
] as const
export type SetupPane = (typeof SETUP_PANES)[number]
export const setupPaneSchema = z.enum(SETUP_PANES)

/**
 * what `startDrag` can drag. `messages` is the texts tile, labelled Grover: since
 * macOS credits the part's Mac permissions to the main Grover app, it drags the main app.
 */
export const SETUP_DRAG_ITEMS = ['messages'] as const
export type SetupDragItem = (typeof SETUP_DRAG_ITEMS)[number]
export const setupDragItemSchema = z.enum(SETUP_DRAG_ITEMS)

/** The pane that grants each OS permission a capability may need. */
export const PERMISSION_PANES: Readonly<Partial<Record<Permission, SetupPane>>> = {
  full_disk_access: 'full_disk_access',
  automation_messages: 'automation',
}

/** The OS permissions some capabilities need, once each, in catalog order. */
export function permissionsOf(ids: readonly CapabilityId[]): Permission[] {
  const out: Permission[] = []
  for (const id of ids)
    for (const p of CAPABILITIES[id].permissions) if (!out.includes(p)) out.push(p)
  return out
}

/** The permissions turning texts on asks for: what the texts device's capabilities need. */
export const TEXTS_PERMISSIONS: readonly Permission[] = permissionsOf(
  capabilitiesRunBy(TEXTS_VENDOR),
)

const permissionState = z.enum(PERMISSION_STATES)

/**
 * `off`: texts are not turned on. `starting`: turned on, the Messages part is not answering yet.
 * `on`: the part is running (its permissions say whether it is ready).
 */
export const TEXTS_SETUP_STATES = ['off', 'starting', 'on', 'failed'] as const
export type TextsSetupState = (typeof TEXTS_SETUP_STATES)[number]

/**
 * why texts that are turned on aren't running, where the app can tell. Set only with
 * `state: 'starting'`; an older app never sends it. `helper_untrusted`: the app refused the
 * process on the part's socket. A part that answers but isn't paired is `off`, not stuck.
 */
export const TEXTS_PROBLEMS = ['helper_not_answering', 'helper_untrusted'] as const
export type TextsProblem = (typeof TEXTS_PROBLEMS)[number]

/** Whether macOS lets the part run in the background (Login Items › Allow in the Background). */
export const BACKGROUND_STATES = ['allowed', 'needs_approval', 'unknown'] as const
export type BackgroundState = (typeof BACKGROUND_STATES)[number]

/** texts on this computer: states, booleans and permissions; no content, ever. */
export const textsSetupStatusSchema = z.strictObject({
  state: z.enum(TEXTS_SETUP_STATES),
  paused: z.boolean(),
  permissions: z.strictObject({
    full_disk_access: permissionState,
    automation_messages: permissionState,
  }),
  background: z.enum(BACKGROUND_STATES),
  /**
   * The app itself (not the part) was given Full Disk Access too. Kept so the page and older apps
   * read each other's status; that is the grant that works (macOS credits the part's access to
   * the app), so no words.
   */
  extraGrant: z.boolean(),
  problem: z.enum(TEXTS_PROBLEMS).exactOptional(),
})
export type TextsSetupStatus = z.infer<typeof textsSetupStatusSchema>

/**
 * `setup.status()`. `texts` is present only where a capability provider
 * offers texts (macOS): absent, never "denied", elsewhere. No message, chat name, handle or token.
 */
export const setupStatusSchema = z.strictObject({
  paired: z.boolean(),
  deviceName: z.string().trim().min(1).max(80).exactOptional(),
  texts: textsSetupStatusSchema.exactOptional(),
})
export type SetupStatus = z.infer<typeof setupStatusSchema>

/** Why a setup call did nothing. */
export const SETUP_FAILURES = [
  'wrong_host', // the pair link names another host than the app's
  'invalid_link',
  'already_used',
  'refused', // the server said no
  'declined', // the person said no in the part's own dialog
  'not_paired', // texts need this computer signed in first
  'unavailable', // this build has no Messages part to turn on or drag (a dev build)
  'part_not_started', // the Messages part never started (macOS stops it on launch in some installs): retrying can't help
  'failed',
] as const
export type SetupFailure = (typeof SETUP_FAILURES)[number]

/** What `pair`, `texts.enable` and `startDrag` answer. Never an object with a `code` key. */
export const setupResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), why: z.enum(SETUP_FAILURES) }),
])
export type SetupResult = z.infer<typeof setupResultSchema>

export const setupPairArgsSchema = z.strictObject({ link: z.string().min(1).max(2000) })
export const setupPaneArgsSchema = z.strictObject({ pane: setupPaneSchema })
export const setupDragArgsSchema = z.strictObject({ item: setupDragItemSchema })
export const setupPauseArgsSchema = z.strictObject({ on: z.boolean() })

/**
 * a `grover://pair` link is taken only when its `host` is the host this build talks to.
 * The code and its verifier never reach the person: the page hands the link straight in.
 */
export function pairLinkHostOk(link: string, buildHost: string): boolean {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return false
  }
  if (url.protocol !== 'grover:' || url.hostname !== 'pair') return false
  const host = url.searchParams.get('host')
  return host !== null && host.length > 0 && host.toLowerCase() === buildHost.toLowerCase()
}

// ---- The texts steps, generated from the catalog ----

export type SetupStepId = 'full_disk_access' | 'automation_messages' | 'login_items'

export interface SetupStep {
  readonly id: SetupStepId
  /** The pane its button opens. */
  readonly pane: SetupPane
  readonly done: boolean
}

export interface SetupSteps {
  readonly steps: readonly SetupStep[]
  /** The first step not done: where a page resumes. Null when texts are ready. */
  readonly next: SetupStepId | null
}

/**
 * one step per permission the texts capabilities need (catalog order), then "Allow in the
 * background" only when macOS asks for it. A step is done when its permission is granted; `unknown`
 * is not granted.
 */
export function textsSteps(texts: TextsSetupStatus): SetupSteps {
  const steps: SetupStep[] = []
  for (const p of TEXTS_PERMISSIONS) {
    const pane = PERMISSION_PANES[p]
    if (!pane || (p !== 'full_disk_access' && p !== 'automation_messages')) continue
    steps.push({ id: p, pane, done: texts.permissions[p] === 'granted' })
  }
  if (texts.background === 'needs_approval')
    steps.push({ id: 'login_items', pane: 'login_items', done: false })
  return { steps, next: steps.find((s) => !s.done)?.id ?? null }
}

// ---- The words of each step. "Grover" is the only name. ----

/** the drag tile's label: the main Grover app's name. */
export const DRAG_TILE_LABEL = 'Grover'

/** how long after Open System Settings the step says it is still waiting. */
export const STILL_WAITING_HINT_MS = 60_000

export interface StepWords {
  readonly title: string
  /** One sentence of why. */
  readonly why: string
  /** What to do, one line each. */
  readonly todo: readonly string[]
  readonly button: string
  /** Shown while the step checks itself. */
  readonly waiting: string
}

export const STEP_WORDS: Readonly<Record<SetupStepId, StepWords>> = {
  full_disk_access: {
    title: 'Let Grover read your texts',
    why: 'macOS keeps Messages private until you allow it.',
    todo: [
      'Open System Settings',
      'Drag this tile into Full Disk Access',
      'Turn it on',
      'If macOS asks, click Quit & Reopen.',
    ],
    button: 'Open System Settings',
    waiting: 'Waiting for Full Disk Access… (checks itself)',
  },
  automation_messages: {
    title: 'Let Grover use Messages',
    why: 'macOS asks once before Grover can hand a text to Messages.',
    // macOS asks only while Messages is running (else it answers -600): open it first.
    todo: ['Open the Messages app', 'Click Ask now', 'Click Allow when macOS asks about Messages'],
    button: 'Ask now',
    waiting: 'Waiting for you to allow Grover to use Messages…',
  },
  login_items: {
    title: 'Let Grover run in the background',
    why: 'Texts keep working when this window is closed.',
    todo: ['Open System Settings', 'Turn on Grover under Allow in the Background'],
    button: 'Open System Settings',
    waiting: 'Waiting for Allow in the Background…',
  },
}

export const SETUP_HINTS = {
  /** Full Disk Access still missing 60 s after Open System Settings. */
  stillWaiting:
    'Still waiting? Drag the Grover tile from this window into the list, then turn it on.',
} as const

export const SETUP_DONE_WORDS = {
  title: 'Texts are on',
  body: 'Pause anytime from the Grover menu. Grover reads only what it needs to answer you, and only when you ask.',
  button: 'Go to your Grover chat',
} as const

/**
 * the extra lines a step shows. `sinceSettingsOpenedMs` is how long ago the person pressed
 * Open System Settings on the Full Disk Access step (null if they haven't).
 */
export function setupHints(
  texts: TextsSetupStatus,
  sinceSettingsOpenedMs: number | null,
): string[] {
  const hints: string[] = []
  if (
    texts.permissions.full_disk_access !== 'granted' &&
    sinceSettingsOpenedMs !== null &&
    sinceSettingsOpenedMs >= STILL_WAITING_HINT_MS
  )
    hints.push(SETUP_HINTS.stillWaiting)
  return hints
}
