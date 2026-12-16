import { app, session, type BaseWindow } from 'electron'
import { secureView } from '../shell/secure-view'
import { assertBrowserPartition } from '../tabs/partitions'
import {
  isWebUrl,
  lockBrowserSession,
  refuseClientCertificate,
  saveDownloadsOf,
} from './browser-session'
import { createPopupGuard, isRealInput, rateLimited } from './popup-guard'
import type { PersonView, PersonViewState, PersonViews } from './person-tabs'

// the Electron side of a
// person's browser tab. Built by `secureView()` (context isolation, sandbox, no Node, no
// `<webview>`) with NO preload, so the bridge never reaches a page; in `persist:grover-browser-me`
// or a Private tab's own in-memory `grover-browser-<uuid>` (never the app's, the canvas's or
// Grover's tabs'); the network on. NO CDP: nothing here touches `webContents.debugger`, so the
// cloud can't attach. `window.open` becomes a tab of the same chat, downloads go to the
// system Downloads folder, permissions are refused.

const EMPTY: PersonViewState = {
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
}

// the browser tabs' webContents ids; one app-level listener answers for them only.
const browserContents = new Set<number>()
let certListening = false
function refuseClientCertificates(): void {
  if (certListening) return
  certListening = true
  app.on('select-client-certificate', (event, contents, _url, _list, callback) => {
    if (contents) refuseClientCertificate(browserContents, contents.id, event, callback)
  })
}

export function electronPersonViews(
  getWindow: () => BaseWindow | null,
  log: (code: string) => void,
): PersonViews {
  return {
    create({ partition, hooks }): PersonView {
      assertBrowserPartition(partition) // refuses a Grover tab's, the canvas's, the app's
      const view = secureView({ partition }) // no preload
      const wc = view.webContents
      const ses = wc.session
      lockBrowserSession(ses)
      refuseClientCertificates()
      const contentsId = wc.id
      browserContents.add(contentsId)
      const stopDownloads = saveDownloadsOf(
        ses,
        wc.id,
        () => app.getPath('downloads'),
        log,
        undefined,
        (name) => hooks.downloaded(name),
      )
      // a window the page asks for is a tab of the same chat and profile, never a native window.
      // only just after real input on this page, and only a few at a time.
      const guard = createPopupGuard()
      const logRefused = rateLimited(log)
      wc.on('before-input-event', (_e, input) => {
        if (isRealInput(input.type)) guard.noteInput()
      })
      wc.on('input-event', (_e, input) => {
        if (isRealInput(input.type)) guard.noteInput()
      })
      wc.setWindowOpenHandler(({ url }) => {
        if (guard.allow()) hooks.popup(url)
        else logRefused('browser_popup_refused')
        return { action: 'deny' }
      })
      // A page that leaves for a non-web address (javascript:, file:, a custom scheme) stays put.
      const webOnly = (e: { url: string; preventDefault(): void }): void => {
        if (!isWebUrl(e.url)) e.preventDefault()
      }
      wc.on('will-navigate', webOnly)
      wc.on('will-redirect', webOnly)
      const changed = (): void => hooks.changed()
      for (const ev of [
        'page-title-updated',
        'did-navigate',
        'did-navigate-in-page',
        'did-start-loading',
        'did-stop-loading',
      ] as const)
        wc.on(ev as 'did-navigate', changed)
      wc.on('render-process-gone', () => hooks.crashed())
      let placed = false
      let gone = false
      const win = (): BaseWindow | null => {
        const w = getWindow()
        return w && !w.isDestroyed() ? w : null
      }
      return {
        state() {
          if (gone || wc.isDestroyed()) return EMPTY
          const h = wc.navigationHistory
          return {
            url: wc.getURL(),
            title: wc.getTitle(),
            loading: wc.isLoading(),
            canGoBack: h.canGoBack(),
            canGoForward: h.canGoForward(),
          }
        },
        load(url) {
          if (!gone && !wc.isDestroyed()) void wc.loadURL(url).catch(() => undefined) // the error page shows
        },
        back() {
          if (!gone && !wc.isDestroyed() && wc.navigationHistory.canGoBack())
            wc.navigationHistory.goBack()
        },
        forward() {
          if (!gone && !wc.isDestroyed() && wc.navigationHistory.canGoForward())
            wc.navigationHistory.goForward()
        },
        reload() {
          if (!gone && !wc.isDestroyed()) wc.reload()
        },
        stop() {
          if (!gone && !wc.isDestroyed()) wc.stop()
        },
        place(rect) {
          const w = win()
          if (!w || gone || wc.isDestroyed()) return
          w.contentView.addChildView(view) // adding again moves it to the top
          placed = true
          view.setVisible(true)
          view.setBounds(rect)
        },
        unplace() {
          if (!placed) return
          placed = false
          win()?.contentView.removeChildView(view)
        },
        destroy() {
          if (gone) return
          gone = true
          browserContents.delete(contentsId)
          stopDownloads()
          if (placed) win()?.contentView.removeChildView(view)
          placed = false
          if (!wc.isDestroyed()) wc.close()
        },
      }
    },
    // a Private tab's partition is in memory; Electron never frees a session, so empty it.
    // the person's profile at an account boundary too: cookies and storage, the cache and
    // any HTTP auth, all finished before it resolves (a tab opened after waits on it).
    async wipe(partition) {
      assertBrowserPartition(partition)
      const ses = session.fromPartition(partition)
      await Promise.all([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()])
    },
  }
}
