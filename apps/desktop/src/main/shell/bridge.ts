import { ipcMain, type WebContents } from 'electron'
import { BRIDGE_EVENTS } from '../../contracts/bridge'
import type { IpcHandler, IpcSender } from '../../contracts/ipc'
import type { Bridge } from './bridge-handlers'
import type { Log } from './log'
import type { TabsPort } from '../../contracts/tabs'

// registers the bridge's handlers on `ipcMain`. A call
// is from the main view's top frame or it is refused: the sender is built here from the event, so
// an iframe, a tab view or any other contents is `isMainFrame: false`.

export function senderOf(
  event: { sender: WebContents; senderFrame?: { url: string } | null },
  main: WebContents,
): IpcSender {
  const frame = event.senderFrame
  return {
    url: frame?.url ?? '',
    isMainFrame: event.sender === main && frame != null && frame === main.mainFrame,
  }
}

export function registerBridge(
  bridge: Bridge,
  main: WebContents,
  tabs: TabsPort,
  isGroverPage: () => boolean,
  log: Log,
): () => void {
  for (const [channel, h] of Object.entries<IpcHandler>(bridge.handlers)) {
    ipcMain.handle(channel, (event, raw: unknown) => h(senderOf(event, main), raw))
  }
  // the main view hears only the scrubbed list, only while it shows a Grover page.
  let pushing = false
  let again = false
  const push = (): void => {
    if (main.isDestroyed() || !isGroverPage()) return
    if (pushing) {
      again = true // an event during a push: send the newest list when this one lands
      return
    }
    pushing = true
    void bridge
      .list()
      .then((list) => {
        if (!main.isDestroyed() && isGroverPage())
          main.send(BRIDGE_EVENTS.tabsChanged.channel, list)
      })
      .catch(() => log('tabs_push_failed'))
      .finally(() => {
        pushing = false
        if (again) {
          again = false
          push()
        }
      })
  }
  const stopEvents = tabs.events(push)
  // the id only, to the main view only, while it shows a Grover page.
  const stopInput = bridge.onInput((id) => {
    if (!main.isDestroyed() && isGroverPage()) main.send(BRIDGE_EVENTS.tabsInput.channel, id)
  })
  // the words a canvas click sent, to the main view only, while it shows a Grover page.
  const stopCanvas = bridge.onCanvasSend((sent) => {
    if (!main.isDestroyed() && isGroverPage()) main.send(BRIDGE_EVENTS.canvasSent.channel, sent)
  })
  // one chat's person tabs, to the main view only, while it shows a Grover page. Nothing
  // about them goes anywhere else.
  const stopBrowser = bridge.onBrowserChange((e) => {
    if (!main.isDestroyed() && isGroverPage()) main.send(BRIDGE_EVENTS.browserChanged.channel, e)
  })
  // pty@1: an attached PTY's bytes, and the bound account's exits and signals, over IPC to the main
  // view only, while it shows a Grover page.
  const toPage =
    (channel: string) =>
    (payload: unknown): void => {
      if (!main.isDestroyed() && isGroverPage()) main.send(channel, payload)
    }
  const stopPtys = [
    bridge.onPtyData(toPage(BRIDGE_EVENTS.ptyData.channel)),
    bridge.onPtyExit(toPage(BRIDGE_EVENTS.ptyExit.channel)),
    bridge.onPtySignal(toPage(BRIDGE_EVENTS.ptySignal.channel)),
    // screen@1: why a live track ended outside the page, to the main view only.
    bridge.onScreenEnded(toPage(BRIDGE_EVENTS.screenEnded.channel)),
    // update@1: a newer release, and how getting it goes.
    bridge.onUpdateChange(toPage(BRIDGE_EVENTS.updateChanged.channel)),
  ]
  // A committed main-frame navigation (a reload too) or a crash drops the page's attachments; the
  // PTYs run on. A navigation that never commits leaves the page as it was.
  const dropPage = (): void => bridge.dropPage()
  main.on('did-navigate', dropPage)
  main.on('render-process-gone', dropPage)
  return () => {
    stopEvents()
    stopInput()
    stopCanvas()
    stopBrowser()
    for (const stop of stopPtys) stop()
    if (!main.isDestroyed()) {
      main.off('did-navigate', dropPage)
      main.off('render-process-gone', dropPage)
    }
    bridge.dropPage()
    for (const channel of Object.keys(bridge.handlers)) ipcMain.removeHandler(channel)
  }
}
