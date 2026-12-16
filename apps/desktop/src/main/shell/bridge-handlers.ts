import {
  BRIDGE_CHANNELS,
  BRIDGE_VERSION,
  CAPABILITIES,
  tabViewSchema,
  type BridgeChannel,
  type BrowserChanged,
  type CanvasSent,
  type DeviceStatus,
  type Platform,
  type SessionData,
  type TabId,
  type TabView,
} from '../../contracts/bridge'
import {
  allowMainFrameOf,
  handle,
  type ChannelName,
  type IpcAnswer,
  type IpcHandler,
  type IpcLog,
} from '../../contracts/ipc'
import type { TabsPort } from '../../contracts/tabs'
import type { PersonTabs } from '../browser/person-tabs'
import type { CanvasTab } from '../canvas/canvas-tab'
import { createActivity } from '../device/view/activity'
import type { ProfileBridge } from '../device/view/profile-bridge'
import { createSessionBridge, type SessionBridge } from '../session-host/session-bridge'
import type { SetupPort, TextsSetup } from '../setup/setup'
import { createPlacer, type Placed, type Placer, type PlacerDeps } from './placement.rules'
import { isUpdateRequired } from './update.rules'

// the main-process side of
// the bridge, with no Electron: `bridge.ts` passes each `IpcHandler` to `ipcMain.handle`. The same
// specs run on `fakeBridgeHost` and on this.

export interface BridgeEnv {
  readonly origin: string
  readonly tabs: TabsPort
  readonly shellVersion: string
  readonly platform: Platform
  /** who is paired and connected; this shell holds no device, the device module supplies it. */
  device(): DeviceStatus
  /** `setup@1`; its texts calls only where a provider brings them. */
  readonly setup: SetupPort
  readonly placement: Omit<PlacerDeps, 'tabs'>
  /** `profile@1`, the `me` partition's sites (host names only). */
  readonly profile: ProfileBridge
  /** `canvas@1`, the one canvas tab. */
  readonly canvas: CanvasTab
  /** `session@1`; absent, every session call answers `unsupported`. */
  readonly sessions?: SessionBridge
  /** `browser@1`; absent, every browser call answers `unsupported`. */
  readonly browser?: PersonTabs
  readonly log?: IpcLog
  readonly now?: () => number
}

/** id, title, the url without query or fragment, loading, shown. Nothing else. */
export function scrubTab(t: TabView): TabView {
  let url = ''
  try {
    const u = new URL(t.url)
    url = u.origin === 'null' ? '' : `${u.origin}${u.pathname}`
  } catch {
    url = ''
  }
  return tabViewSchema.parse({
    id: t.id,
    title: t.title,
    url,
    loading: t.loading,
    shown: t.shown,
  })
}

/** paired and connected (and the device id); never a token, whatever the source holds. */
export function scrubDevice(d: DeviceStatus): DeviceStatus {
  return {
    paired: d.paired,
    connected: d.connected,
    ...(d.deviceId === undefined ? {} : { deviceId: d.deviceId }),
  }
}

const answer = (p: Placed): null | { code: 'not_found' | 'invalid' } =>
  p.ok ? null : { code: p.code }

export interface Bridge {
  readonly handlers: Readonly<Record<ChannelName, IpcHandler>>
  readonly placer: Placer
  list(): Promise<TabView[]>
  /** the shown tab took the person's input; at most once a second a tab. */
  onInput(fn: (id: TabId) => void): () => void
  /** a click on the canvas page sent words (checked and capped by the canvas tab). */
  onCanvasSend(fn: (sent: CanvasSent) => void): () => void
  /** a person tab changed; the main view only, never the cloud. */
  onBrowserChange(fn: (e: BrowserChanged) => void): () => void
  /** the byte stream of the main view's session attachments. */
  onSessionData(fn: (data: SessionData) => void): () => void
  /** the main view's page went; its attachments are dropped, its sessions run on. */
  dropSessionPage(): void
}

export function createBridge(env: BridgeEnv): Bridge {
  const placer = createPlacer({ ...env.placement, tabs: env.tabs })
  const sessions = env.sessions ?? createSessionBridge({ host: null, origin: env.origin })
  const allow = allowMainFrameOf(env.origin)
  const make = <A, R>(
    def: BridgeChannel<A, R>,
    fn: (args: A) => IpcAnswer<R> | Promise<IpcAnswer<R>>,
  ): [ChannelName, IpcHandler] => [def.channel, handle(def.channel, allow, def.schema, fn, env.log)]
  // the web lists work tabs only; a view page is shown by the id the API gave the web.
  const list = async (): Promise<TabView[]> =>
    (await env.tabs.list()).filter((t) => !env.tabs.isViewPage(t.id)).map(scrubTab)
  // below the minimum version the shell answers no tab call.
  const tabsGate = <R>(fn: () => Promise<R>): Promise<R | { code: 'unsupported' }> =>
    isUpdateRequired() ? Promise.resolve({ code: 'unsupported' as const }) : fn()

  const handlers = Object.fromEntries([
    make(BRIDGE_CHANNELS.appInfo, () => ({
      version: BRIDGE_VERSION,
      shell: env.shellVersion,
      platform: env.platform,
      capabilities: [...CAPABILITIES],
    })),
    make(BRIDGE_CHANNELS.tabsList, () => tabsGate(list)),
    make(BRIDGE_CHANNELS.tabsShow, ({ id, rect }) =>
      tabsGate(async () => answer(await placer.show(id, rect))),
    ),
    make(BRIDGE_CHANNELS.tabsHide, ({ id }) => tabsGate(async () => answer(await placer.hide(id)))),
    make(BRIDGE_CHANNELS.deviceStatus, () => scrubDevice(env.device())),
    // host names only, the `me` partition only; the site argument is a host name (zod).
    make(BRIDGE_CHANNELS.profileList, () => env.profile.list()),
    make(BRIDGE_CHANNELS.profileClear, async ({ site }) => (await env.profile.clear(site), null)),
    ...setupHandlers(env.setup, make),
    ...canvasHandlers(env.canvas, make),
    ...sessionHandlers(sessions, make),
    ...browserHandlers(env.browser ?? null, make),
  ]) as Record<ChannelName, IpcHandler>

  const onInput = (fn: (id: TabId) => void): (() => void) => {
    const activity = createActivity({
      shown: () => placer.shown(),
      report: fn,
      ...(env.now ? { now: env.now } : {}),
    })
    return env.tabs.onInput((id) => activity.input(id))
  }

  return {
    handlers,
    placer,
    list,
    onInput,
    onCanvasSend: (fn) => env.canvas.onSend(fn),
    onBrowserChange: (fn) => env.browser?.onChange(fn) ?? (() => undefined),
    onSessionData: (fn) => sessions.onData(fn),
    dropSessionPage: () => sessions.dropPage(),
  }
}

/**
 * the `session@1` handlers, behind the main view's top frame like
 * every bridge call. The session bridge decides (LocalHost over IPC). Shared with `fakeBridgeHost`.
 */
export function sessionHandlers(
  sessions: SessionBridge,
  make: Make,
): Array<[ChannelName, IpcHandler]> {
  const C = BRIDGE_CHANNELS
  return [
    make(C.sessionStart, (o) => sessions.start(o)),
    make(C.sessionAttach, ({ sessionId }) => sessions.attach(sessionId)),
    make(C.sessionInput, ({ sessionId, attachmentId, bytes }) =>
      sessions.input(sessionId, attachmentId, bytes),
    ),
    make(C.sessionResize, ({ sessionId, attachmentId, cols, rows }) =>
      sessions.resize(sessionId, attachmentId, { cols, rows }),
    ),
    make(C.sessionShare, ({ sessionId }) => sessions.share(sessionId)),
    make(C.sessionPause, ({ sessionId }) => sessions.pause(sessionId)),
    make(C.sessionStop, ({ sessionId }) => sessions.stop(sessionId)),
    // only an exact `unauthorized` keeps sessions; any other reason is a sign-out.
    make(C.sessionAccount, ({ account, reason }) =>
      sessions.account(
        account,
        reason === undefined || reason === 'unauthorized' ? reason : 'signed_out',
      ),
    ),
    make(C.sessionNudges, ({ sessionId, on }) => sessions.nudges(sessionId, on)),
    make(C.sessionListAdapters, () => sessions.listAdapters()),
    make(C.sessionNudge, ({ sessionId, messages, clicks }) =>
      sessions.nudge(sessionId, { messages, clicks }),
    ),
    make(C.sessionReplay, ({ sessionId }) => sessions.replay(sessionId)),
  ]
}

/**
 * the `canvas@1` handlers, behind the main view's top frame like every bridge
 * call. The canvas tab decides (its address rule, its placement). Shared with `fakeBridgeHost`.
 */
export function canvasHandlers(
  canvas: Pick<CanvasTab, 'open' | 'show' | 'hide' | 'close'>,
  make: Make,
): Array<[ChannelName, IpcHandler]> {
  const C = BRIDGE_CHANNELS
  return [
    make(C.canvasOpen, (o) => canvas.open(o)),
    make(C.canvasShow, ({ rect }) => canvas.show(rect)),
    make(C.canvasHide, () => canvas.hide()),
    make(C.canvasClose, () => canvas.close()),
  ]
}

/**
 * the `browser@1` handlers, behind the main view's top frame like
 * every bridge call (`make` checks the sender, zod both ways). The person-tab manager decides (the
 * address rule, the cap, the sleep); with none, every call answers `unsupported`. Never reaches
 * `TabsPort`. Shared with `fakeBridgeHost`.
 */
export function browserHandlers(
  browser: PersonTabs | null,
  make: Make,
): Array<[ChannelName, IpcHandler]> {
  const C = BRIDGE_CHANNELS
  const b = <R>(fn: (t: PersonTabs) => R): R | { code: 'unsupported' } =>
    browser ? fn(browser) : { code: 'unsupported' as const }
  return [
    make(C.browserList, ({ threadId }) => b((t) => t.list(threadId))),
    make(C.browserOpen, (o) => b((t) => t.open(o))),
    make(C.browserNavigate, ({ id, url }) => b((t) => t.navigate(id, url))),
    make(C.browserBack, ({ id }) => b((t) => t.back(id))),
    make(C.browserForward, ({ id }) => b((t) => t.forward(id))),
    make(C.browserReload, ({ id }) => b((t) => t.reload(id))),
    make(C.browserStop, ({ id }) => b((t) => t.stop(id))),
    make(C.browserShow, ({ id, rect }) => b((t) => t.show(id, rect))),
    make(C.browserHide, ({ id }) => b((t) => t.hide(id))),
    make(C.browserClose, ({ id }) => b((t) => t.close(id))),
  ]
}

export type Make = <A, R>(
  def: BridgeChannel<A, R>,
  fn: (args: A) => IpcAnswer<R> | Promise<IpcAnswer<R>>,
) => [ChannelName, IpcHandler]

/**
 * the `setup@1` handlers. `make` puts each behind the main view's top
 * frame with zod on both sides; with no provider that brings texts, the texts channels
 * answer `unsupported`. Shared with `fakeBridgeHost`, so the fake answers as this does.
 */
export function setupHandlers(setup: SetupPort, make: Make): Array<[ChannelName, IpcHandler]> {
  const texts = <R>(fn: (t: TextsSetup) => Promise<R>): Promise<R | { code: 'unsupported' }> =>
    setup.texts ? fn(setup.texts) : Promise.resolve({ code: 'unsupported' as const })
  const C = BRIDGE_CHANNELS
  return [
    make(C.setupStatus, () => setup.status()),
    make(C.setupPair, ({ link }) => setup.pair(link)),
    make(C.setupSignIn, async () => (await setup.signIn(), null)),
    make(C.setupOpenSettings, ({ pane }) => texts(async (t) => (await t.openSettings(pane), null))),
    make(C.setupStartDrag, ({ item }) => texts((t) => t.startDrag(item))),
    make(C.setupTextsEnable, () => texts((t) => t.enable())),
    make(C.setupTextsDisable, () => texts(async (t) => (await t.disable(), null))),
    make(C.setupTextsPause, ({ on }) => texts(async (t) => (await t.pause(on), null))),
    make(C.setupTextsShowExclusions, () => texts(async (t) => (await t.showExclusions(), null))),
    make(C.setupTextsCheckAutomation, () => texts(async (t) => (await t.checkAutomation(), null))),
  ]
}
