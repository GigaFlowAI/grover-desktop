import { ipcMain, type BaseWindow, type WebContents } from 'electron'
import { CANVAS_ARG, CANVAS_PAGE_SEND, canvasAddress } from '../../contracts/canvas-address'
import { secureView } from '../shell/secure-view'
import { canvasPreloadPath } from '../shell/paths'
import { guardCanvas } from './canvas-guard'
import { isCanvasPartition, type CanvasTab, type CanvasView, type CanvasViews } from './canvas-tab'

// the Electron side of the canvas tab. Built by
// `secureView()` (context isolation, sandbox, no Node, no `<webview>`, `window.open`
// denied) in its own in-memory partition, with the canvas preload and the chat's id as its
// argument. Navigation off its canvas address is refused, downloads are cancelled, permissions are
// refused, and the partition's every request meets `guardCanvas`.

/** Nothing listens here: a connection through it fails at once. */
const DEAD_PROXY = 'http://127.0.0.1:9'

export function electronCanvasViews(window: BaseWindow, origin: string): CanvasViews {
  return {
    create({ threadId, partition, gone }): CanvasView {
      if (!isCanvasPartition(partition)) throw new Error(`not a canvas partition: ${partition}`)
      const view = secureView({
        partition,
        preload: canvasPreloadPath(),
        additionalArguments: [`--${CANVAS_ARG}=${threadId}`],
        // a key counts as the person's input in the page that gets it, so a page
        // that took the keyboard as it loaded could send words on the next key they typed elsewhere.
        focusOnNavigation: false,
      })
      const wc = view.webContents
      const ses = wc.session
      const unguard = guardCanvas(ses, { origin, threadId })
      ses.setPermissionRequestHandler((_wc, _p, callback) => callback(false))
      ses.setPermissionCheckHandler(() => false)
      // WebRTC (STUN/TURN) and DNS prefetch never meet `onBeforeRequest`, and CSP cannot
      // stop WebRTC. So no UDP outside a proxy, and every connection but the Grover origin's goes
      // to a proxy that answers nothing (Chromium also skips DNS prefetch behind a proxy).
      wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
      const proxied = ses
        .setProxy({ proxyRules: DEAD_PROXY, proxyBypassRules: new URL(origin).host })
        .catch(() => undefined)
      wc.on('render-process-gone', () => gone())
      const onDownload = (e: { preventDefault(): void }, item: Electron.DownloadItem): void => {
        e.preventDefault()
        item.cancel()
      }
      ses.on('will-download', onDownload)
      // a page that sets `location`, submits a form or follows a link stays put.
      const stay = (e: { url: string; preventDefault(): void }): void => {
        if (!canvasAddress(e.url, origin, threadId)) e.preventDefault()
      }
      wc.on('will-navigate', stay)
      wc.on('will-redirect', stay)
      wc.on('will-frame-navigate', (e) => {
        if (!e.isMainFrame || !canvasAddress(e.url, origin, threadId)) e.preventDefault()
      })
      wc.setWindowOpenHandler(() => ({ action: 'deny' }))
      let placed = false
      return {
        contentsId: wc.id,
        load: async (url) => {
          await proxied
          if (!wc.isDestroyed()) await wc.loadURL(url)
        },
        place(rect) {
          if (wc.isDestroyed()) return
          window.contentView.addChildView(view) // adding again moves it to the top
          placed = true
          view.setBounds(rect)
        },
        unplace() {
          if (!placed) return
          placed = false
          if (!window.isDestroyed()) window.contentView.removeChildView(view)
        },
        destroy() {
          unguard()
          ses.removeListener('will-download', onDownload)
          if (!wc.isDestroyed()) wc.close()
          void ses.clearStorageData().catch(() => undefined)
        },
      }
    },
  }
}

/** the canvas page's channel; the sender is built here from the event, never trusted. */
export function registerCanvasSend(tab: CanvasTab): () => void {
  ipcMain.handle(CANVAS_PAGE_SEND, (event, raw: unknown) => {
    const sender: WebContents = event.sender
    const frame = event.senderFrame
    return tab.receive(
      {
        contentsId: sender.id,
        isMainFrame:
          frame != null &&
          frame.parent === null &&
          frame.processId === sender.mainFrame.processId &&
          frame.routingId === sender.mainFrame.routingId,
        url: frame?.url ?? '',
      },
      raw,
    )
  })
  return () => ipcMain.removeHandler(CANVAS_PAGE_SEND)
}
