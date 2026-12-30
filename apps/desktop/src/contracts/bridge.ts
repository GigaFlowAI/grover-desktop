/* eslint max-lines: ["error", { "max": 402, "skipBlankLines": true, "skipComments": true }] -- 2026-12-18: one registry of every bridge channel; browser@1 (1.6.0), pty@1 and app.account (1.10.0), screen@1 (2.2.0), update@1 (2.4.0), pick@1 (2.5.0) */
import { z } from 'zod'
import {
  setupDragArgsSchema,
  setupPairArgsSchema,
  setupPaneArgsSchema,
  setupPauseArgsSchema,
  setupResultSchema,
  setupStatusSchema,
  type SetupDragItem,
  type SetupPane,
  type SetupResult,
  type SetupStatus,
} from '@grover/device-protocol'
import {
  browserChangedSchema,
  browserOpenSchema,
  browserTabIdSchema,
  browserTabSchema,
  type BrowserApi,
} from './browser'
import { canvasThreadIdSchema } from './canvas-address'
import { CANVAS_WORDS_MAX } from './canvas-protocol'
import {
  claudeCodeResultSchema,
  claudeCodeStatusSchema,
  claudeUseArgsSchema,
  type ClaudeSetupApi,
} from './claude-code'
import { channelName, ipcErrorSchema, type ChannelName, type ChannelSchema } from './ipc'
import {
  pickBytesSchema,
  pickDoneArgsSchema,
  pickedSchema,
  pickReadArgsSchema,
  type PickApi,
} from './pick'
import {
  appAccountArgsSchema,
  ptyAckArgsSchema,
  ptyAttachedSchema,
  ptyDataSchema,
  ptyExitSchema,
  ptyIdArgsSchema,
  ptyListedSchema,
  ptyProbeArgsSchema,
  ptyProbeSchema,
  ptyChatArgsSchema,
  ptyResizeArgsSchema,
  ptySignalSchema,
  ptySpawnArgsSchema,
  ptySpawnedSchema,
  ptyWriteArgsSchema,
  type AppApi,
  type PtyApi,
} from './pty'
import {
  SCREEN_DISPLAYS_MAX,
  SCREEN_WINDOWS_MAX,
  screenArmedSchema,
  screenDisplaySchema,
  screenEndedSchema,
  screenIdArgsSchema,
  screenRectSchema,
  screenStatusSchema,
  type ScreenApi,
} from './screen'
import {
  updateRestartArgsSchema,
  updateRestartedSchema,
  updateShowArgsSchema,
  updateStateSchema,
  type UpdateApi,
} from './update'

export * from './browser'
export * from './claude-code'
export * from './pick'
export * from './pty'
export * from './screen'
export * from './update'

// the seam between the web app
// and the desktop. The web app owns every pixel of UI; the bridge only lets it put a native tab
// view over a rectangle it reserved, and take it away. `window.groverDesktop` is `GroverDesktop`.
// Imports only zod, the protocol and its siblings. `setup@1` adds the first-run
// calls; its shapes are the protocol package's (`bridge.ts`), so the pages read the same contract.
// 1.2.0: `profile@1` and `tabs.onInput`, both additive.
// 1.3.0: `setup.texts.enable` may answer `part_not_started` (the Messages part never started); a
// page that doesn't know the reason reads it as any other failure.
// 1.4.0: `canvas@1`, the chat's canvas tab and the words its page sends; additive.
// 1.5.0: `session@1`, the owner's agent sessions on this computer and their
// byte stream; additive.
// 1.6.0: `browser@1`, the tabs a person opens in a group chat's
// strip, outside `tabs@1`; additive. `busy` joins the error codes (the person-tab cap).
// 1.7.0: `session.listAdapters` (the registered adapters as this
// computer sees them, local and read-only), `session.nudge` and `session.replay`; additive.

// 1.8.0: `session.account` takes an optional reason with a null account.
// 1.9.0: `BrowserTab.download`, the last file a tab saved (name only, and when); additive.
// 1.10.0 (agent sessions revision 4): `pty@1`, a PTY by launch grant, its bytes, acks, exits and
// signals, and `app.account` on `app@1`, the one account binding; additive.
// 2.0.0 (agent sessions revision 4): `session@1` removed, so a major. The shell always loads the
// current web app, which reaches agent sessions through `pty@1` only; a page that still asks for
// `session@1` finds it unsupported (`supports`) and shows Start's app note.
// 2.1.0: `setup.claude`, Claude Code on this computer (find it,
// or take the path the person gives, and remember it); `pty.probe` may answer `needsSetup` when
// nothing is remembered. Additive: a page tests for `setup.claude`, so a 2.0 shell shows no row.
// 2.2.0: `screen@1`, one display for the page's `getDisplayMedia`
// with Grover's windows hidden from it; setup@1's pane list gains `screen_recording`. Additive: a
// page tests `supports('screen@1')`, so a 2.1 shell shows no share button.
// 2.3.0: `pty.chat`, chat lines appended to a PTY's `chat.md`.
// 2.4.0: `update@1`, a newer Mac release and the two calls that install
// it. Additive: a page tests `supports('update@1')`, so a 2.3 shell shows no button.
// 2.5.0: `pick@1`, one dialog for files and folders, on a Mac only. Additive: a page tests for
// `pick`, so a 2.4 shell and other computers keep the browser's own pickers.
export const BRIDGE_VERSION = '2.5.0' // semver; minor = additive, major = breaking

/** A capability is never removed inside a major. */
export const capabilitySchema = z.enum([
  'app@1',
  'tabs@1',
  'device@1',
  'setup@1',
  'profile@1',
  'canvas@1',
  'browser@1',
  'pty@1',
  'screen@1',
  'update@1',
  'pick@1',
])
export type Capability = z.infer<typeof capabilitySchema>
export const CAPABILITIES: readonly Capability[] = capabilitySchema.options

/** The id the cloud's `tab_open` got back; the API keys its rows by it. */
export const tabIdSchema = z.string().min(1).max(100)
export type TabId = z.infer<typeof tabIdSchema>

/** CSS px in the main view's viewport. */
export const rectSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().min(0),
  height: z.number().finite().min(0),
})
export type Rect = z.infer<typeof rectSchema>

/** only these fields; `url` is origin and path, no query. State comes from the backend. */
export const tabViewSchema = z.strictObject({
  id: tabIdSchema,
  title: z.string().max(300),
  url: z.string().max(2000),
  loading: z.boolean(),
  shown: z.boolean(),
})
export type TabView = z.infer<typeof tabViewSchema>

/** no token. */
export const deviceStatusSchema = z.strictObject({
  paired: z.boolean(),
  connected: z.boolean(),
  deviceId: z.string().max(200).exactOptional(),
})
export type DeviceStatus = z.infer<typeof deviceStatusSchema>

/** a host name (`github.com`), never a URL, a cookie name or a value. */
export const siteSchema = z
  .string()
  .min(1)
  .max(253)
  .regex(/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*$/i)
export const profileSiteSchema = z.strictObject({ site: siteSchema })
export type ProfileSite = z.infer<typeof profileSiteSchema>

export const platformSchema = z.enum(['darwin', 'win32', 'linux'])
export const bridgeInfoSchema = z.strictObject({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  shell: z.string().regex(/^\d+\.\d+\.\d+$/),
  platform: platformSchema,
  capabilities: z.array(capabilitySchema),
})
export type BridgeInfo = z.infer<typeof bridgeInfoSchema>

/** What a bridge call rejects with. */
export const bridgeErrorSchema = ipcErrorSchema
export type BridgeError = z.infer<typeof bridgeErrorSchema>

export type Unsubscribe = () => void

export interface GroverDesktop {
  readonly bridge: { readonly version: string; readonly shell: string; readonly platform: Platform }
  readonly capabilities: readonly Capability[]
  /** call this before using a capability, so an old shell degrades instead of failing. */
  supports(c: Capability): boolean
  readonly tabs: {
    // 'tabs@1'
    list(): Promise<TabView[]>
    show(id: TabId, rect: Rect): Promise<void>
    hide(id: TabId): Promise<void>
    onChange(fn: (tabs: TabView[]) => void): Unsubscribe
    /** the person clicked, typed or scrolled in the shown tab; at most 1/s a tab. */
    onInput(fn: (id: TabId) => void): Unsubscribe
  }
  readonly device: {
    // 'device@1'
    status(): Promise<DeviceStatus>
  }
  readonly setup: SetupApi
  readonly profile: ProfileApi
  readonly canvas: CanvasApi
  readonly browser: BrowserApi
  readonly pty: PtyApi
  readonly app: AppApi
  readonly screen: ScreenApi
  readonly update: UpdateApi
  /** on a Mac only; absent elsewhere and on an older shell. */
  readonly pick?: PickApi
}

/** what the canvas tab is asked to open: the open chat and the keyed URL the API minted. */
export const canvasOpenSchema = z.strictObject({
  threadId: canvasThreadIdSchema,
  url: z.string().min(1).max(2000),
})
export type CanvasOpen = z.infer<typeof canvasOpenSchema>

/** what a click on the canvas page sends to the main view: the chat and the words only. */
export const canvasSentSchema = z.strictObject({
  threadId: canvasThreadIdSchema,
  words: z
    .string()
    .min(1)
    .max(CANVAS_WORDS_MAX * 2),
})
export type CanvasSent = z.infer<typeof canvasSentSchema>

/**
 * 'canvas@1', the one canvas tab (the open chat's). `open`
 * loads the keyed canvas URL (a newer version reloads it); `show` places it over the rect the page
 * reserved; `hide` takes it away; `close` ends it and wipes its partition. `onSend` hears the
 * words a click on the page sent.
 */
export interface CanvasApi {
  open(o: CanvasOpen): Promise<void>
  show(rect: Rect): Promise<void>
  hide(): Promise<void>
  close(): Promise<void>
  onSend(fn: (sent: CanvasSent) => void): Unsubscribe
}

/**
 * 'profile@1', what this computer keeps in `persist:grover-tabs-me`, the
 * sign-ins Grover's view and the work tabs use. Host names only: no cookie name or value crosses.
 */
export interface ProfileApi {
  /** The registrable host names with cookies there, sorted. */
  list(): Promise<ProfileSite[]>
  /** Removes that site's cookies and storage; every site's when no site is given. */
  clear(site?: string): Promise<void>
}

/**
 * 'setup@1'. `status`, `pair` and `signIn` exist on every computer;
 * `openSettings`, `startDrag` and `texts` exist only where a capability provider brings texts (the
 * macOS one), so a page tests for them instead of for a platform.
 */
export interface SetupApi {
  /** state only; a page polls it at most every 2 s. */
  status(): Promise<SetupStatus>
  /** the `grover://pair` link `pair-start` made; taken only for this build's host. */
  pair(link: string): Promise<SetupResult>
  /** Opens the person's own browser on the Grover platform, where they approve this computer. */
  signIn(): Promise<void>
  readonly openSettings?: (pane: SetupPane) => Promise<void>
  readonly startDrag?: (item: SetupDragItem) => Promise<SetupResult>
  readonly texts?: TextsSetupApi
  /** Claude Code on this computer; absent on an older shell. */
  readonly claude?: ClaudeSetupApi
}

export interface TextsSetupApi {
  enable(): Promise<SetupResult>
  disable(): Promise<void>
  pause(on: boolean): Promise<void>
  showExclusions(): Promise<void>
  /** raises the Automation prompt now, with the step on screen. */
  checkAutomation(): Promise<void>
}

/** The setup areas a capability provider can bring (passed to the preload by the main process). */
export const SETUP_AREAS = ['texts'] as const
export type SetupArea = (typeof SETUP_AREAS)[number]
export type Platform = z.infer<typeof platformSchema>

export interface BridgeChannel<A, R> {
  readonly channel: ChannelName
  readonly capability: Capability
  readonly schema: ChannelSchema<A, R>
}

function def<A, R>(
  area: string,
  method: string,
  capability: Capability,
  schema: ChannelSchema<A, R>,
): BridgeChannel<A, R> {
  return { channel: channelName(area, method, 1), capability, schema }
}

const idArgs = z.strictObject({ id: tabIdSchema })
const showArgs = z.strictObject({ id: tabIdSchema, rect: rectSchema })
const clearArgs = z.strictObject({ site: siteSchema.exactOptional() })
const browserIdArgs = z.strictObject({ id: browserTabIdSchema })
const browserNavigateArgs = z.strictObject({
  id: browserTabIdSchema,
  url: z.string().min(1).max(2000),
})
const browserShowArgs = z.strictObject({ id: browserTabIdSchema, rect: rectSchema })
const browserListArgs = z.strictObject({ threadId: canvasThreadIdSchema })
const none = z.undefined()
const ok = z.null() // a call with nothing to say answers null (never an object with a `code`)

/** every channel the web app can call, by its name: the shell's handler list. */
export const BRIDGE_CHANNELS = {
  appInfo: def('app', 'info', 'app@1', { args: none, answer: bridgeInfoSchema }),
  tabsList: def('tabs', 'list', 'tabs@1', { args: none, answer: z.array(tabViewSchema) }),
  tabsShow: def('tabs', 'show', 'tabs@1', { args: showArgs, answer: ok }),
  tabsHide: def('tabs', 'hide', 'tabs@1', { args: idArgs, answer: ok }),
  deviceStatus: def('device', 'status', 'device@1', { args: none, answer: deviceStatusSchema }),
  setupStatus: def('setup', 'status', 'setup@1', { args: none, answer: setupStatusSchema }),
  setupPair: def('setup', 'pair', 'setup@1', {
    args: setupPairArgsSchema,
    answer: setupResultSchema,
  }),
  setupSignIn: def('setup', 'signIn', 'setup@1', { args: none, answer: ok }),
  setupOpenSettings: def('setup', 'openSettings', 'setup@1', {
    args: setupPaneArgsSchema,
    answer: ok,
  }),
  setupStartDrag: def('setup', 'startDrag', 'setup@1', {
    args: setupDragArgsSchema,
    answer: setupResultSchema,
  }),
  setupTextsEnable: def('setup', 'textsEnable', 'setup@1', {
    args: none,
    answer: setupResultSchema,
  }),
  setupTextsDisable: def('setup', 'textsDisable', 'setup@1', { args: none, answer: ok }),
  setupTextsPause: def('setup', 'textsPause', 'setup@1', {
    args: setupPauseArgsSchema,
    answer: ok,
  }),
  setupTextsShowExclusions: def('setup', 'textsShowExclusions', 'setup@1', {
    args: none,
    answer: ok,
  }),
  setupTextsCheckAutomation: def('setup', 'textsCheckAutomation', 'setup@1', {
    args: none,
    answer: ok,
  }),
  setupClaudeStatus: def('setup', 'claudeStatus', 'setup@1', {
    args: none,
    answer: claudeCodeStatusSchema,
  }),
  setupClaudeCheck: def('setup', 'claudeCheck', 'setup@1', {
    args: none,
    answer: claudeCodeResultSchema,
  }),
  setupClaudeUse: def('setup', 'claudeUse', 'setup@1', {
    args: claudeUseArgsSchema,
    answer: claudeCodeResultSchema,
  }),
  setupClaudeChoose: def('setup', 'claudeChoose', 'setup@1', {
    args: none,
    answer: claudeCodeResultSchema,
  }),
  profileList: def('profile', 'list', 'profile@1', {
    args: none,
    answer: z.array(profileSiteSchema),
  }),
  profileClear: def('profile', 'clear', 'profile@1', { args: clearArgs, answer: ok }),
  canvasOpen: def('canvas', 'open', 'canvas@1', { args: canvasOpenSchema, answer: ok }),
  canvasShow: def('canvas', 'show', 'canvas@1', {
    args: z.strictObject({ rect: rectSchema }),
    answer: ok,
  }),
  canvasHide: def('canvas', 'hide', 'canvas@1', { args: none, answer: ok }),
  canvasClose: def('canvas', 'close', 'canvas@1', { args: none, answer: ok }),
  browserList: def('browser', 'list', 'browser@1', {
    args: browserListArgs,
    answer: z.array(browserTabSchema),
  }),
  browserOpen: def('browser', 'open', 'browser@1', {
    args: browserOpenSchema,
    answer: z.strictObject({ id: browserTabIdSchema }),
  }),
  browserNavigate: def('browser', 'navigate', 'browser@1', {
    args: browserNavigateArgs,
    answer: ok,
  }),
  browserBack: def('browser', 'back', 'browser@1', { args: browserIdArgs, answer: ok }),
  browserForward: def('browser', 'forward', 'browser@1', { args: browserIdArgs, answer: ok }),
  browserReload: def('browser', 'reload', 'browser@1', { args: browserIdArgs, answer: ok }),
  browserStop: def('browser', 'stop', 'browser@1', { args: browserIdArgs, answer: ok }),
  browserShow: def('browser', 'show', 'browser@1', { args: browserShowArgs, answer: ok }),
  browserHide: def('browser', 'hide', 'browser@1', { args: browserIdArgs, answer: ok }),
  browserClose: def('browser', 'close', 'browser@1', { args: browserIdArgs, answer: ok }),
  appAccount: def('app', 'account', 'app@1', { args: appAccountArgsSchema, answer: ok }),
  ptyProbe: def('pty', 'probe', 'pty@1', { args: ptyProbeArgsSchema, answer: ptyProbeSchema }),
  ptySpawn: def('pty', 'spawn', 'pty@1', { args: ptySpawnArgsSchema, answer: ptySpawnedSchema }),
  ptyAttach: def('pty', 'attach', 'pty@1', { args: ptyIdArgsSchema, answer: ptyAttachedSchema }),
  ptyWrite: def('pty', 'write', 'pty@1', { args: ptyWriteArgsSchema, answer: ok }),
  ptyResize: def('pty', 'resize', 'pty@1', { args: ptyResizeArgsSchema, answer: ok }),
  ptyChat: def('pty', 'chat', 'pty@1', { args: ptyChatArgsSchema, answer: ok }),
  ptyKill: def('pty', 'kill', 'pty@1', { args: ptyIdArgsSchema, answer: ok }),
  ptyList: def('pty', 'list', 'pty@1', { args: none, answer: z.array(ptyListedSchema).max(64) }),
  ptyAck: def('pty', 'ack', 'pty@1', { args: ptyAckArgsSchema, answer: ok }),
  screenStatus: def('screen', 'status', 'screen@1', { args: none, answer: screenStatusSchema }),
  screenDisplays: def('screen', 'displays', 'screen@1', {
    args: none,
    answer: z.array(screenDisplaySchema).max(SCREEN_DISPLAYS_MAX),
  }),
  screenArm: def('screen', 'arm', 'screen@1', {
    args: screenIdArgsSchema,
    answer: screenArmedSchema,
  }),
  screenOwnWindows: def('screen', 'ownWindows', 'screen@1', {
    args: screenIdArgsSchema,
    answer: z.array(screenRectSchema).max(SCREEN_WINDOWS_MAX),
  }),
  // the page stopped its track; joins screen@1 itself (2.2.0 never shipped).
  screenRelease: def('screen', 'release', 'screen@1', { args: none, answer: ok }),
  updateShow: def('update', 'show', 'update@1', {
    args: updateShowArgsSchema,
    answer: updateStateSchema,
  }),
  updateStart: def('update', 'start', 'update@1', { args: none, answer: updateStateSchema }),
  updateRestart: def('update', 'restart', 'update@1', {
    args: updateRestartArgsSchema,
    answer: updateRestartedSchema,
  }),
  pickChoose: def('pick', 'choose', 'pick@1', { args: none, answer: pickedSchema.nullable() }),
  pickRead: def('pick', 'read', 'pick@1', { args: pickReadArgsSchema, answer: pickBytesSchema }),
  pickDone: def('pick', 'done', 'pick@1', { args: pickDoneArgsSchema, answer: ok }),
} as const

/** The `setup@1` channels a capability provider brings; without one they answer `unsupported`. */
export const SETUP_PROVIDER_CHANNELS = [
  BRIDGE_CHANNELS.setupOpenSettings,
  BRIDGE_CHANNELS.setupStartDrag,
  BRIDGE_CHANNELS.setupTextsEnable,
  BRIDGE_CHANNELS.setupTextsDisable,
  BRIDGE_CHANNELS.setupTextsPause,
  BRIDGE_CHANNELS.setupTextsShowExclusions,
  BRIDGE_CHANNELS.setupTextsCheckAutomation,
].map((c) => c.channel)

/** Pushed by the main process to the main view; parsed by the preload before the page sees it. */
export const BRIDGE_EVENTS = {
  tabsChanged: { channel: channelName('tabs', 'changed', 1), payload: z.array(tabViewSchema) },
  /** the shown tab took the person's input (the id only, no content). */
  tabsInput: { channel: channelName('tabs', 'input', 1), payload: tabIdSchema },
  /** a click on the canvas page sent words (the chat and the words, nothing else). */
  canvasSent: { channel: channelName('canvas', 'sent', 1), payload: canvasSentSchema },
  /** a person tab changed: that chat's list, to the main view only (never to the cloud). */
  browserChanged: { channel: channelName('browser', 'changed', 1), payload: browserChangedSchema },
  /** pty@1: an attached PTY's output, to the main view only. */
  ptyData: { channel: channelName('pty', 'data', 1), payload: ptyDataSchema },
  /** pty@1: a PTY of the bound account ended (its code; null when a signal ended it). */
  ptyExit: { channel: channelName('pty', 'exit', 1), payload: ptyExitSchema },
  /** pty@1: a file the plan declared in the PTY's config folder was touched (its name only). */
  ptySignal: { channel: channelName('pty', 'signal', 1), payload: ptySignalSchema },
  /** screen@1: a live track ended outside the page (why only), to the main view only. */
  screenEnded: { channel: channelName('screen', 'ended', 1), payload: screenEndedSchema },
  /** update@1: the update's state changed, to the main view only. */
  updateChanged: { channel: channelName('update', 'changed', 1), payload: updateStateSchema },
} as const

/** a rect with no area, or wholly outside the viewport, hides instead of showing. */
export function rectIsVisible(rect: Rect, viewport: { width: number; height: number }): boolean {
  if (rect.width <= 0 || rect.height <= 0) return false
  return (
    rect.x < viewport.width &&
    rect.y < viewport.height &&
    rect.x + rect.width > 0 &&
    rect.y + rect.height > 0
  )
}
