import { basename } from 'node:path'
import { saveDownload, type DownloadItemLike } from '../tabs/downloads'

// what a person's browser tab's session is
// held to, with no Electron import so a spec can run it over a fake session. Permission requests
// (camera, microphone, location, notifications, clipboard read, and the rest) are refused in v1;
// a download lands in the system Downloads folder under a unique name with no dialog, and is never
// opened. A log line is a code, never a file name or a URL.

/** The part of Electron's `Session` this needs. */
export interface BrowserSessionLike {
  setPermissionRequestHandler(
    handler: (contents: unknown, permission: string, callback: (granted: boolean) => void) => void,
  ): void
  setPermissionCheckHandler(handler: () => boolean): void
  on(
    event: 'will-download',
    listener: (e: unknown, item: DownloadItemLike, contents: { readonly id: number }) => void,
  ): unknown
  removeListener(
    event: 'will-download',
    listener: (e: unknown, item: DownloadItemLike, contents: { readonly id: number }) => void,
  ): unknown
}

/** every permission request is refused, and every permission check says no. */
export function lockBrowserSession(ses: BrowserSessionLike): void {
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  ses.setPermissionCheckHandler(() => false)
}

/**
 * this view's downloads (the session is shared by every tab of the profile, so the view's
 * `webContents` id picks them out) go to `dir()` under a unique name; setting a path is what keeps
 * Electron from asking. A failure cancels, never falls back to a dialog. Returns what removes it.
 */
export function saveDownloadsOf(
  ses: BrowserSessionLike,
  contentsId: number,
  dir: () => string,
  log: (code: string) => void = () => undefined,
  save: (item: DownloadItemLike, dir: string) => string = saveDownload,
  saved: (name: string) => void = () => undefined,
): () => void {
  const listener = (_e: unknown, item: DownloadItemLike, from: { readonly id: number }): void => {
    if (from.id !== contentsId) return
    try {
      const path = save(item, dir())
      log('browser_download_saved')
      saved(basename(path)) // the file name only, never the folder
    } catch {
      item.cancel?.()
      log('browser_download_failed')
    }
  }
  ses.on('will-download', listener)
  return () => void ses.removeListener('will-download', listener)
}

/** A page may navigate to a web address only (the address rule, for what a page does itself). */
export const isWebUrl = (url: string): boolean => /^https?:\/\//i.test(url)

/**
 * a page asking for a client certificate gets none, so the OS never offers or
 * sends one silently. `browserContents` holds the ids of the browser tabs' `webContents`; any
 * other (Grover's own tabs, the app) is left to its default. Returns true when it answered.
 */
export function refuseClientCertificate(
  browserContents: ReadonlySet<number>,
  contentsId: number,
  event: { preventDefault(): void },
  callback: () => void,
): boolean {
  if (!browserContents.has(contentsId)) return false
  event.preventDefault()
  callback()
  return true
}
