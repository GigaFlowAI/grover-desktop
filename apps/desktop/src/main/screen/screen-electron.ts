import { join } from 'node:path'
import {
  BaseWindow,
  app,
  desktopCapturer,
  screen,
  systemPreferences,
  type DesktopCapturerSource,
  type WebContents,
} from 'electron'
import { onWindowAnnounced } from '../shell/window-created'
import { createScreenShare, type ScreenShare, type ScreenWindow } from './screen-share'
import { SCREEN_FILE, fileScreenStore } from './screen-store'

// `screen@1` on Electron. The main view's session (and
// only it) gets a display-media request handler, which answers an armed request from the main
// view's top frame with that display's `desktopCapturer` source, video only (no audio, ever), and
// refuses every other. The tab and canvas partitions get no handler and deny every permission,
// `display-capture` included (their own modules). `desktopCapturer` runs only inside the handler,
// after `arm`, so macOS's prompt never comes before Grover's confirm; the system picker is not used.

export interface ElectronScreen {
  readonly share: ScreenShare<DesktopCapturerSource>
  stop(): void
}

export function electronScreen(o: {
  readonly main: WebContents
  readonly origin: string
  readonly log: (event: string) => void
}): ElectronScreen {
  const share = createScreenShare<DesktopCapturerSource>({
    origin: o.origin,
    preflight: () => systemPreferences.getMediaAccessStatus('screen'),
    asked: fileScreenStore(join(app.getPath('userData'), SCREEN_FILE)),
    displays: () => screen.getAllDisplays(),
    primaryId: () => screen.getPrimaryDisplay().id,
    windows: () => BaseWindow.getAllWindows(),
    onWindowCreated(fn) {
      // A BrowserWindow fires `browser-window-created`; the BaseWindows this app makes (OAuth
      // children) are announced by `announceWindow` as they are made.
      const on = (_e: unknown, w: ScreenWindow): void => fn(w)
      app.on('browser-window-created', on)
      const offAnnounced = onWindowAnnounced(fn)
      return () => {
        app.off('browser-window-created', on)
        offAnnounced()
      }
    },
    // DevTools opens in a window no handle reaches, so it can't be hidden: it closes instead.
    closeUnhidable() {
      if (!o.main.isDestroyed() && o.main.isDevToolsOpened()) o.main.closeDevTools()
    },
    onDisplayRemoved(fn) {
      const on = (_e: unknown, d: { id: number }): void => fn(d.id)
      screen.on('display-removed', on)
      return () => void screen.off('display-removed', on)
    },
    async sourceOf(id) {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 0, height: 0 },
      })
      return sources.find((s) => s.display_id === id) ?? null
    },
    log: o.log,
  })
  const session = o.main.session
  session.setDisplayMediaRequestHandler(
    (request, callback) => {
      const frame = request.frame
      void share
        .request({
          isMainTopFrame: !o.main.isDestroyed() && frame !== null && frame === o.main.mainFrame,
          url: frame?.url ?? '',
        })
        .then((source) => callback(source ? { video: source } : null))
        .catch(() => callback(null))
    },
    { useSystemPicker: false },
  )
  const quit = (): void => share.close()
  app.on('before-quit', quit)
  return {
    share,
    stop() {
      app.off('before-quit', quit)
      session.setDisplayMediaRequestHandler(null)
      share.close()
    },
  }
}
