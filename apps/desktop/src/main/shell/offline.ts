import { ipcMain, type WebContents } from 'electron'
import { pathToFileURL } from 'node:url'
import { handle } from '../../contracts/ipc'
import type { Log } from './log'
import { OFFLINE_PAGE, OFFLINE_RETRY, offlineRetrySchema } from './offline-channel'
import { createRetrier, showsOffline } from './retry.rules'
import { staticPath } from './paths'
import { senderOf } from './bridge'

// a main-frame load failure shows the local offline page
// (`static/offline.html`, under its CSP) and retries 2, 4, 8 … 60 s, on `online`, and on Try again.

export const offlineUrl = (): string => pathToFileURL(staticPath(OFFLINE_PAGE)).toString()

export function attachOffline(main: WebContents, fallback: string, log: Log): () => void {
  const page = offlineUrl()
  let target = fallback
  const retrier = createRetrier(
    () => {
      if (!main.isDestroyed()) void main.loadURL(target).catch(() => undefined)
    },
    {
      schedule(ms, fn) {
        const timer = setTimeout(fn, ms)
        return () => clearTimeout(timer)
      },
    },
  )

  main.on('did-fail-load', (_e, errorCode, _desc, url, isMainFrame) => {
    if (!showsOffline({ isMainFrame, errorCode, url }, page)) return
    if (/^https?:/.test(url)) target = url
    log('offline_shown', errorCode)
    void main.loadFile(staticPath(OFFLINE_PAGE))
    retrier.failed()
  })
  main.on('did-finish-load', () => {
    if (main.getURL() !== page && !main.getURL().startsWith('chrome-error:')) retrier.succeeded()
  })

  const retry = handle(
    OFFLINE_RETRY,
    (s) => s.isMainFrame && s.url === page,
    offlineRetrySchema,
    () => {
      log('offline_retry')
      retrier.now()
      return null
    },
    (event) => log(`ipc_${event}`),
  )
  ipcMain.handle(OFFLINE_RETRY, (event, raw: unknown) => retry(senderOf(event, main), raw))

  return () => {
    retrier.stop()
    ipcMain.removeHandler(OFFLINE_RETRY)
  }
}
