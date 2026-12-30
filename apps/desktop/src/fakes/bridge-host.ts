import {
  BRIDGE_CHANNELS,
  BRIDGE_EVENTS,
  BRIDGE_VERSION,
  CAPABILITIES,
  rectIsVisible,
  type BridgeChannel,
  type BridgeError,
  type Capability,
  type DeviceStatus,
  type GroverDesktop,
  type TabId,
} from '../contracts/bridge'
import {
  allowMainFrameOf,
  callChannel,
  handle,
  isIpcError,
  parseEvent,
  type ChannelName,
  type IpcAnswer,
  type IpcHandler,
  type IpcSender,
} from '../contracts/ipc'
import type { TabsPort } from '../contracts/tabs'
import { createActivity } from '../main/device/view/activity'
import {
  createProfileBridge,
  memoryProfileJar,
  type ProfileBridge,
} from '../main/device/view/profile-bridge'
import { createCanvasTab, type CanvasTab } from '../main/canvas/canvas-tab'
import {
  browserHandlers,
  canvasHandlers,
  ptyHandlers,
  screenHandlers,
  pickHandlers,
  setupHandlers,
  updateHandlers,
  claudeHandlers,
} from '../main/shell/bridge-handlers'
import { createAppAccount, type AppAccount } from '../main/shell/app-account'
import type { ClaudeCode } from '../main/pty/claude-code'
import type { PtyBridge } from '../main/pty/pty-bridge'
import { unsupportedPickBridge, type PickBridge } from '../main/pick/picker'
import { unsupportedPtyBridge } from '../main/pty/pty-unsupported'
import { unsupportedScreenBridge, type ScreenBridge } from '../main/screen/screen-api'
import { noUpdateBridge, type UpdateBridge } from '../main/updates/update-api'
import { createSetup, type SetupPort } from '../main/setup/setup'
import {
  appApi,
  browserApi,
  canvasApi,
  pickApi,
  profileApi,
  ptyApi,
  screenApi,
  setupApi,
  updateApi,
} from '../preload/api'
import type { PersonTabs } from '../main/browser/person-tabs'
import { fakePersonTabs } from './browser'
import { fakeCanvasViews } from './canvas'
import { fakeTabs } from './tabs'

// the main-process side of
// the bridge wired to a `TabsPort`, with no Electron, plus the `window.groverDesktop` a page would
// see. The shell builds the real one (ipcMain, preload) and runs the same specs against it; the
// web app's specs use `desktop()` as a stand-in `window.groverDesktop`. A caller is an `IpcSender`:
// `mainFrame` is the app's main view, `tab` is a tab view and `iframe` a frame inside the app.

export interface FakeBridgeHostOptions {
  readonly origin?: string
  readonly tabs?: TabsPort
  readonly device?: DeviceStatus
  /** A shell without a capability answers its channels `unsupported`. */
  readonly capabilities?: readonly Capability[]
  readonly viewport?: { readonly width: number; readonly height: number }
  /** `setup@1`. Default: nothing paired and no texts (as on Windows or Linux). */
  readonly setup?: SetupPort
  /** `profile@1`. Default: an empty `me` partition in memory. */
  readonly profile?: ProfileBridge
  /** `canvas@1`. Default: a canvas tab over in-memory views. */
  readonly canvas?: CanvasTab
  /** `browser@1`. Default: person tabs over in-memory views. */
  readonly browser?: PersonTabs
  /** `pty@1`. Default: no PTYs here (every PTY call answers `unsupported`). */
  readonly ptys?: PtyBridge
  /** `setup.claude`. Default: none here (every call answers `unsupported`). */
  readonly claude?: ClaudeCode
  /** `screen@1`. Default: none here (every call answers `unsupported`). */
  readonly screen?: ScreenBridge
  /** `update@1`. Default: there is never an update. */
  readonly update?: UpdateBridge
  /** `pick@1`, as on a Mac. Default: none here (every call answers `unsupported`). */
  readonly pick?: PickBridge
}

export interface FakeBridgeHost {
  readonly origin: string
  readonly tabs: TabsPort
  readonly canvas: CanvasTab
  readonly browser: PersonTabs
  /** The one account binding `app.account` sets. */
  readonly account: AppAccount
  readonly handlers: Readonly<Record<ChannelName, IpcHandler>>
  /** The channels whose caller was refused, in order. */
  readonly refused: readonly ChannelName[]
  readonly mainFrame: IpcSender
  /** A frame of a tab view (any origin): never allowed. */
  readonly tab: IpcSender
  /** An iframe inside the app's main view: never allowed. */
  readonly iframe: IpcSender
  invoke(channel: ChannelName, raw: unknown, sender?: IpcSender): Promise<IpcAnswer<unknown>>
  /** `window.groverDesktop` as the sender's page sees it; a failed call rejects with a `BridgeError`. */
  desktop(sender?: IpcSender): GroverDesktop
  setDevice(status: DeviceStatus): void
}

export function fakeBridgeHost(o: FakeBridgeHostOptions = {}): FakeBridgeHost {
  const origin = o.origin ?? 'https://app.example.test'
  const tabs = o.tabs ?? fakeTabs()
  const capabilities = o.capabilities ?? CAPABILITIES
  const viewport = o.viewport ?? { width: 1280, height: 800 }
  let device: DeviceStatus = o.device ?? { paired: false, connected: false }
  const setup =
    o.setup ??
    createSetup({
      origin,
      device: () => null,
      texts: () => null,
      openExternal: () => Promise.resolve(),
      log: () => undefined,
    })
  const profile = o.profile ?? createProfileBridge(memoryProfileJar())
  const canvas =
    o.canvas ??
    createCanvasTab({
      origin,
      views: fakeCanvasViews(),
      placement: { viewport: () => viewport, zoom: () => 1, offset: () => ({ x: 0, y: 0 }) },
    })
  const browser = o.browser ?? fakePersonTabs()
  const ptys = o.ptys ?? unsupportedPtyBridge()
  const screen = o.screen ?? unsupportedScreenBridge()
  const update = o.update ?? noUpdateBridge()
  const account = createAppAccount([ptys, screen])
  let shownId: TabId | null = null
  const refused: ChannelName[] = []
  const mainFrame: IpcSender = { url: `${origin}/canvas`, isMainFrame: true }
  const tab: IpcSender = { url: 'https://shop.example.test/cart', isMainFrame: true }
  const iframe: IpcSender = { url: `${origin}/embed`, isMainFrame: false }

  const make = <A, R>(
    def: BridgeChannel<A, R>,
    fn: (args: A) => IpcAnswer<R> | Promise<IpcAnswer<R>>,
  ): [ChannelName, IpcHandler] => [
    def.channel,
    handle(
      def.channel,
      allowMainFrameOf(origin),
      def.schema,
      (args) => (capabilities.includes(def.capability) ? fn(args) : { code: 'unsupported' }),
      (event, channel) => event === 'origin' && refused.push(channel),
    ),
  ]
  const fromPort = async (p: Promise<{ ok: true } | { ok: false; code: string }>) => {
    const r = await p
    if (r.ok) return null
    return { code: r.code === 'not_found' ? 'not_found' : 'invalid' } as const
  }

  const handlers = Object.fromEntries([
    make(BRIDGE_CHANNELS.appInfo, () => ({
      version: BRIDGE_VERSION,
      shell: '0.0.0',
      platform: 'linux' as const,
      capabilities: [...capabilities],
    })),
    // work tabs only; a view page is shown by the id the API gave the page.
    make(BRIDGE_CHANNELS.tabsList, async () =>
      (await tabs.list()).filter((t) => !tabs.isViewPage(t.id)),
    ),
    make(BRIDGE_CHANNELS.tabsShow, async ({ id, rect }) => {
      // no area, or wholly outside the viewport, hides.
      const visible = rectIsVisible(rect, viewport)
      const r = await fromPort(visible ? tabs.show(id, rect) : tabs.hide(id))
      if (r === null) shownId = visible ? id : shownId === id ? null : shownId
      return r
    }),
    make(BRIDGE_CHANNELS.tabsHide, async ({ id }) => {
      if (shownId === id) shownId = null
      return fromPort(tabs.hide(id))
    }),
    make(BRIDGE_CHANNELS.deviceStatus, () => device),
    make(BRIDGE_CHANNELS.profileList, () => profile.list()),
    make(BRIDGE_CHANNELS.profileClear, async ({ site }) => (await profile.clear(site), null)),
    ...setupHandlers(setup, make),
    ...claudeHandlers(o.claude ?? null, make),
    ...canvasHandlers(canvas, make),
    ...browserHandlers(browser, make),
    ...ptyHandlers(ptys, account, make),
    ...screenHandlers(screen, make),
    ...updateHandlers(update, make),
    ...pickHandlers(o.pick ?? unsupportedPickBridge(), make),
  ]) as Record<ChannelName, IpcHandler>

  const invoke: FakeBridgeHost['invoke'] = (channel, raw, sender = mainFrame) => {
    const h = handlers[channel]
    return h ? h(sender, raw) : Promise.resolve({ code: 'unsupported' as const })
  }

  const desktop = (sender: IpcSender = mainFrame): GroverDesktop => {
    const call = async <A, R>(def: BridgeChannel<A, R>, args: A): Promise<R> => {
      const out = await callChannel(
        (c, raw) => invoke(c, raw, sender),
        def.channel,
        def.schema,
        args,
      )
      // The page's promise rejects with the BridgeError object itself, as the real preload's does.
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      if (isIpcError(out)) throw out satisfies BridgeError
      return out
    }
    return {
      bridge: { version: BRIDGE_VERSION, shell: '0.0.0', platform: 'linux' },
      capabilities,
      supports: (c) => capabilities.includes(c),
      tabs: {
        list: () => call(BRIDGE_CHANNELS.tabsList, undefined),
        show: async (id, rect) => void (await call(BRIDGE_CHANNELS.tabsShow, { id, rect })),
        hide: async (id) => void (await call(BRIDGE_CHANNELS.tabsHide, { id })),
        onChange(fn) {
          // The real push goes only to the app's main view.
          if (!allowMainFrameOf(origin)(sender)) return () => undefined
          return tabs.events(() => {
            void tabs.list().then((list) => {
              const work = list.filter((t) => !tabs.isViewPage(t.id))
              const parsed = parseEvent(BRIDGE_EVENTS.tabsChanged.payload, work)
              if (parsed) fn(parsed)
            })
          })
        },
        onInput(fn) {
          if (!allowMainFrameOf(origin)(sender)) return () => undefined
          // the shown tab only, once a second, the id only (as the shell's).
          const activity = createActivity({ shown: () => shownId, report: fn })
          return tabs.onInput((id) => activity.input(id))
        },
      },
      device: { status: () => call(BRIDGE_CHANNELS.deviceStatus, undefined) },
      setup: setupApi(call, setup.texts ? ['texts'] : []),
      profile: profileApi(call),
      // The real push goes only to the app's main view.
      canvas: canvasApi(call, (channel, fn) => {
        if (!allowMainFrameOf(origin)(sender) || channel !== BRIDGE_EVENTS.canvasSent.channel)
          return () => undefined
        return canvas.onSend((sent) => fn(sent))
      }),
      // the person-tab list also goes only to the app's main view.
      browser: browserApi(call, (channel, fn) => {
        if (!allowMainFrameOf(origin)(sender) || channel !== BRIDGE_EVENTS.browserChanged.channel)
          return () => undefined
        return browser.onChange((e) => fn(e))
      }),
      // pty@1's events also go only to the app's main view.
      pty: ptyApi(call, (channel, fn) => {
        if (!allowMainFrameOf(origin)(sender)) return () => undefined
        if (channel === BRIDGE_EVENTS.ptyData.channel) return ptys.onData((d) => fn(d))
        if (channel === BRIDGE_EVENTS.ptyExit.channel) return ptys.onExit((e) => fn(e))
        if (channel === BRIDGE_EVENTS.ptySignal.channel) return ptys.onSignal((x) => fn(x))
        return () => undefined
      }),
      app: appApi(call),
      // screen@1's event also goes only to the app's main view.
      screen: screenApi(call, (channel, fn) => {
        if (!allowMainFrameOf(origin)(sender) || channel !== BRIDGE_EVENTS.screenEnded.channel)
          return () => undefined
        return screen.onEnded((why) => fn(why))
      }),
      // update@1's event also goes only to the app's main view.
      update: updateApi(call, (channel, fn) => {
        if (!allowMainFrameOf(origin)(sender) || channel !== BRIDGE_EVENTS.updateChanged.channel)
          return () => undefined
        return update.onChange((state) => fn(state))
      }),
      ...(o.pick ? { pick: pickApi(call) } : {}),
    }
  }

  return {
    origin,
    tabs,
    canvas,
    browser,
    account,
    handlers,
    refused,
    mainFrame,
    tab,
    iframe,
    invoke,
    desktop,
    setDevice: (s) => void (device = s),
  }
}
