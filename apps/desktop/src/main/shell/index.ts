import { Menu, app, net, shell, type BaseWindow, type WebContentsView } from 'electron'
import { DESKTOP_START_PATH } from '@grover/device-protocol'
import type { DesktopModule, Deps, PortMap } from '../compose'
import { setupAreasFor } from '../capabilities/registry'
import type { Capabilities } from '../capabilities/types'
import { createSetup, type SetupDevice } from '../setup/setup'
import type { DeviceStatus, SetupArea } from '../../contracts/bridge'
import type { TabsPort } from '../../contracts/tabs'
import { bindBrowserWindow, followPageAccount } from '../browser'
import { followWorkAccount } from '../tabs'
import { electronMainView } from './main-view'
import { electronCanvasViews, registerCanvasSend } from '../canvas/canvas-electron'
import { createCanvasTab } from '../canvas/canvas-tab'
import { electronProfileJar } from '../device/view/electron-cookies'
import { createProfileBridge, type ProfileBridge } from '../device/view/profile-bridge'
import { createBridge } from './bridge-handlers'
import { asGroverLink, BUILD } from './build-flavour'
import { pairFromClipboard } from './dev-pair'
import { registerBridge } from './bridge'
import { deepLinkArg, parseDeepLink } from './deeplink.rules'
import { log } from './log'
import { menuTemplate } from './menu.rules'
import { lockNavigation } from './navigation'
import { attachOffline } from './offline'
import { UPDATE_PAGE } from './offline-channel'
import { isGroverUrl, type TrustedOrigins } from './origins.rules'
import { attachPopups } from './popups'
import { staticPath } from './paths'
import { lazyTabs } from './lazy-tabs'
import { checkUpdateRequired, setUpdateRequired } from './update.rules'
import { createMainWindow } from './window'
import { electronPicker } from '../pick/pick-electron'
import { electronScreen } from '../screen/screen-electron'
import { guardMainSession } from './main-session'
import { currentPlatform, nodePlatformName } from '../../platform'
import type { ExtraItem } from './menu.rules'

// the
// shell module. It makes the window and the main view, loads the Grover origin unchanged, locks
// navigation, and exposes the bridge. It injects no script or CSS into the page.

export interface ShellHandle {
  readonly window: BaseWindow
  readonly view: WebContentsView
  /** A `grover://` link, from the command line, a second launch or the OS. */
  openLink(raw: string): void
}

export interface ShellOptions {
  /** The device module supplies the device's state; until then nothing is paired. */
  readonly device?: () => DeviceStatus
  /** A test names its tabs; the app asks the port the tabs module provides. */
  readonly tabs?: (deps: Deps) => TabsPort
  /** A test names its registry; the app asks the port the capabilities module provides. */
  readonly capabilities?: (deps: Deps) => Capabilities | null
  /** A test names the setup areas; the app asks the registry for this platform's. */
  readonly setupAreas?: readonly SetupArea[]
  /** a test names its jar; the app reads `persist:grover-tabs-me`. */
  readonly profile?: ProfileBridge
  readonly onReady?: (handle: ShellHandle) => void
}

const UPDATE_CHECK_MS = 6 * 3_600_000

/** A port an earlier module provided, or null (a test, or the module failed to register). */
function maybe<K extends keyof PortMap>(deps: Deps, key: K): PortMap[K] | null {
  try {
    return deps.ports.need(key)
  } catch {
    return null
  }
}

export function createShellModule(opts: ShellOptions = {}): DesktopModule {
  return {
    name: 'shell',
    register(deps) {
      const trusted: TrustedOrigins = { origin: deps.origin }
      const version = app.getVersion()
      // The registry registers after the shell (it fills the shell's menu): looked up per call.
      const caps = (): Capabilities | null =>
        opts.capabilities ? opts.capabilities(deps) : maybe(deps, 'capabilities')
      const { window, view } = createMainWindow({
        userData: app.getPath('userData'),
        origin: deps.origin,
        version,
        setupAreas: opts.setupAreas ?? setupAreasFor(currentPlatform()),
      })
      const wc = view.webContents
      const tabs = opts.tabs?.(deps) ?? lazyTabs(deps.ports)
      const onGrover = (): boolean => isGroverUrl(wc.getURL(), trusted)

      // `screen@1` on macOS only (asked of the one platform check): the
      // display-media handler on this session, nowhere else; elsewhere every call is `unsupported`.
      const screen =
        currentPlatform() === 'macos'
          ? electronScreen({ main: wc, origin: deps.origin, log: (event) => log(event) })
          : null
      // notifications, media and pointer lock for the Grover origin; display-capture
      // while armed.
      guardMainSession(wc, deps.origin, () => screen?.share.armed() ?? false)

      lockNavigation(wc, trusted, log)
      attachPopups(wc, log)
      const stopOffline = attachOffline(wc, deps.origin, log)

      // The device channel registers after the shell, so it is looked up per call.
      const device = (): SetupDevice | null => maybe(deps, 'device')
      const setup = createSetup({
        origin: deps.origin,
        device,
        texts: () => caps()?.texts ?? null,
        // Only the Grover origin's connect page is opened from here.
        openExternal: (url) => shell.openExternal(url),
        log: (event) => log(event),
      })
      // the drag tile drags the file the provider names out of the main view.
      deps.ports.provide('mainView', electronMainView(wc))

      const zoom = (): number => wc.getZoomFactor()
      const viewport = (): { width: number; height: number } => {
        const b = view.getBounds()
        return { width: b.width / zoom(), height: b.height / zoom() }
      }
      const offset = (): { x: number; y: number } => {
        const b = view.getBounds()
        return { x: b.x, y: b.y }
      }
      // the one canvas tab, its own kind, outside the tabs port.
      const canvas = createCanvasTab({
        origin: deps.origin,
        views: electronCanvasViews(window, deps.origin),
        placement: { viewport, zoom, offset },
        log: (event) => log(event),
      })
      const stopCanvasSend = registerCanvasSend(canvas)
      // the person's browser tabs (their own module, outside the tabs port) draw in this
      // window, over the area the page reserves, scaled as the canvas is.
      bindBrowserWindow(window, { viewport, zoom, offset })
      const browser = maybe(deps, 'browser')
      const ptys = maybe(deps, 'ptys')
      const update = maybe(deps, 'update')
      const bridge = createBridge({
        origin: deps.origin,
        tabs,
        shellVersion: version,
        platform: nodePlatformName(currentPlatform()),
        device: opts.device ?? (() => device()?.status() ?? { paired: false, connected: false }),
        setup,
        profile: opts.profile ?? createProfileBridge(electronProfileJar),
        canvas,
        ...(ptys ? { ptys } : {}),
        ...(screen ? { screen: screen.share } : {}),
        ...(update ? { update } : {}),
        // one dialog for files and folders, which only macOS has.
        ...(currentPlatform() === 'macos' ? { pick: electronPicker(window) } : {}),
        claude: maybe(deps, 'claudeCode'),
        ...(browser ? { browser } : {}),
        log: (event, channel) => log(`ipc_${event}`, channel.length),
        placement: {
          viewport,
          zoom,
          offset,
          nextFrame(fn) {
            const t = setTimeout(fn, 16)
            return () => clearTimeout(t)
          },
        },
      })
      const stopBridge = registerBridge(bridge, wc, tabs, onGrover, log)

      // The browser tabs belong to the account the page names through `app.account` (the one
      // binding, read-only here): nothing shows until it does, and
      // another account wipes them first.
      const stopAccount = browser ? followPageAccount(bridge.pageAccount, browser) : () => undefined

      // Grover's work tabs' profile follows the same account: another account, signed out
      // or a 401 empties it before a work tab opens in it again.
      const workTabs = maybe(deps, 'tabsAccount')
      const stopWorkAccount = workTabs
        ? followWorkAccount(bridge.pageAccount, workTabs)
        : () => undefined

      // a main-frame navigation or reload leaves no tab over the next page.
      wc.on('did-start-navigation', (e) => {
        if (!e.isMainFrame || e.isSameDocument) return
        void bridge.placer.hideAll().catch(() => log('hide_failed'))
        canvas.close() // the canvas belongs to the page that opened it
        browser?.hideAll() // a person tab never stays over the next page
      })
      wc.on('render-process-gone', () => {
        void bridge.placer.hideAll().catch(() => undefined)
        canvas.close()
        browser?.hideAll()
      })

      const openLink = (raw: string): void => {
        const link = parseDeepLink(asGroverLink(raw, BUILD.flavour.scheme))
        if (!link) return log('deeplink_ignored')
        const front = (): void => {
          if (window.isMinimized()) window.restore()
          window.focus()
        }
        if (link.kind === 'open') {
          front()
          log('deeplink_open')
          void wc.loadURL(`${deps.origin}${link.path}`).catch(() => undefined)
        } else {
          log('deeplink_pair')
          // Taken only after this app's own sign-in, for this build's host.
          void setup.pairFromLink(link.link).then((r) => {
            // A refused link changes nothing, not even which window is in front.
            if (!r.ok) return
            front()
            void wc.loadURL(`${deps.origin}${DESKTOP_START_PATH}`).catch(() => undefined)
          })
        }
      }

      // the providers' items (Pause Texts, …) arrive through the `menu` port; each set
      // rebuilds the menu.
      let extra: readonly ExtraItem[] = []
      // the dev build's Developer › Turn on Texts runs the `setup@1` calls.
      let textsOn = false
      let reads = 0
      const readTextsOn = async (): Promise<void> => {
        const read = ++reads
        const status = await setup.texts?.status().catch(() => null)
        if (read !== reads) return // a later read (after a toggle) answers instead
        const on = !!status && status.state !== 'off'
        if (on !== textsOn) {
          textsOn = on
          buildMenu()
        }
      }
      const toggleTexts = async (): Promise<void> => {
        const t = setup.texts
        if (!t) return
        // Decide from a fresh read, never from a label an older read left.
        const s = await t.status().catch(() => null)
        if (s && s.state !== 'off') await t.disable()
        else {
          const r = await t.enable()
          if (!r.ok) log(`dev_texts_${r.why}`) // a dev build without the part: unavailable
        }
        await readTextsOn()
      }
      const buildMenu = (): void =>
        Menu.setApplicationMenu(
          Menu.buildFromTemplate(
            menuTemplate({
              isPackaged: app.isPackaged,
              version,
              platform: nodePlatformName(currentPlatform()),
              devBuild: BUILD.flavour.name === 'dev',
              extra,
              actions: {
                reload: () => wc.reload(),
                back: () => wc.navigationHistory.canGoBack() && wc.navigationHistory.goBack(),
                forward: () =>
                  wc.navigationHistory.canGoForward() && wc.navigationHistory.goForward(),
                zoomIn: () => wc.setZoomFactor(Math.min(3, zoom() + 0.1)),
                zoomOut: () => wc.setZoomFactor(Math.max(0.5, zoom() - 0.1)),
                zoomReset: () => wc.setZoomFactor(1),
                devTools: () => screen?.share.protecting() || wc.toggleDevTools(),
                pairFromClipboard: () => void pairFromClipboard(window, log),
                ...(setup.texts
                  ? {
                      texts: {
                        on: textsOn,
                        toggle: () => void toggleTexts().catch(() => undefined),
                      },
                    }
                  : {}),
              },
            }),
          ),
        )
      buildMenu()
      deps.ports.provide('menu', {
        setItems(items) {
          extra = items
          buildMenu()
          void readTextsOn()
        },
      })

      // a second launch brings this window forward and hands over its link.
      const onSecond = (_e: unknown, argv: string[]): void => {
        const link = deepLinkArg(argv)
        if (link) openLink(link)
        else {
          if (window.isMinimized()) window.restore()
          window.focus()
        }
      }
      app.on('second-instance', onSecond)
      const onOpenUrl = (e: { preventDefault(): void }, url: string): void => {
        e.preventDefault()
        openLink(url)
      }
      app.on('open-url', onOpenUrl)
      if (app.isPackaged) app.setAsDefaultProtocolClient(BUILD.flavour.scheme)

      // the kill switch. Absent today, so this changes nothing.
      const check = (): void => {
        void checkUpdateRequired(version, deps.origin, deps.identity, (u, headers) =>
          net.fetch(u, { headers }),
        ).then((required) => {
          setUpdateRequired(required)
          if (required) {
            log('update_required')
            void wc.loadFile(staticPath(UPDATE_PAGE))
          }
        })
      }
      const updateTimer = setInterval(check, UPDATE_CHECK_MS)
      updateTimer.unref()
      check()

      const first = deepLinkArg(process.argv)
      const start = first ? parseDeepLink(first) : null
      void wc
        .loadURL(`${deps.origin}${start?.kind === 'open' ? start.path : '/'}`)
        .catch(() => undefined) // a failure shows the offline page (did-fail-load)
      if (start?.kind === 'pair') openLink(first ?? '')
      opts.onReady?.({ window, view, openLink })
      log('shell_ready')
      update?.opened() // an update waiting to hear that this version opened

      return () => {
        clearInterval(updateTimer)
        app.off('second-instance', onSecond)
        app.off('open-url', onOpenUrl)
        stopAccount()
        stopWorkAccount()
        stopBridge()
        screen?.stop()
        stopCanvasSend()
        canvas.close()
        browser?.hideAll()
        bindBrowserWindow(null, null)
        stopOffline()
        if (!window.isDestroyed()) window.close()
      }
    },
  }
}

export const shellModule: DesktopModule = createShellModule()
