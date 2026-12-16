import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'

// a download in a tab goes to ~/Downloads/Grover/<tab> and is
// never opened. There is no local prompt (the web canvas shows the step); this file imports no
// `shell`, so nothing here can open what arrived (`downloads.rules.spec.ts` checks the source).

export const downloadsRoot = (home: string = homedir()): string => join(home, 'Downloads', 'Grover')

/** A tab's folder. The tab id is cleaned so it cannot climb out of the root. */
export const tabDownloadsDir = (tabId: string, root: string = downloadsRoot()): string =>
  join(root, tabId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100) || '_')

/** The path a download is saved to: the server's file name, reduced to a plain, safe name. */
export function downloadPath(dir: string, suggested: string): string {
  const name = basename(suggested.replace(/\\/g, '/'))
    // eslint-disable-next-line no-control-regex -- control characters are the point
    .replace(/[\u0000-\u001f<>:"|?*]/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 200)
  return join(dir, name || 'download')
}

/** What a session's `will-download` handler needs from the item. */
export interface DownloadItemLike {
  getFilename(): string
  setSavePath(path: string): void
  cancel?(): void
  /** Electron's `DownloadItem`: `done` fires once, whether it finished, was cancelled or failed. */
  once?(event: 'done', listener: () => void): unknown
}

/** Paths handed to downloads that have not finished: two at once never get the same one. */
const inFlight = new Set<string>()

/** Saves the item under the tab's folder with no dialog. Returns the path. */
/** `a.pdf` taken: `a (1).pdf`, `a (2).pdf`... so a second download never overwrites the first. */
export function uniquePath(
  path: string,
  exists: (p: string) => boolean = existsSync,
  reserved: ReadonlySet<string> = inFlight,
): string {
  const taken = (p: string): boolean => reserved.has(p) || exists(p)
  if (!taken(path)) return path
  const ext = extname(path)
  const stem = path.slice(0, path.length - ext.length)
  for (let n = 1; n < 1000; n++) {
    if (!taken(`${stem} (${n})${ext}`)) return `${stem} (${n})${ext}`
  }
  return `${stem} (${Date.now()})${ext}`
}

export function saveDownload(
  item: DownloadItemLike,
  dir: string,
  exists: (p: string) => boolean = existsSync,
  reserved: Set<string> = inFlight,
): string {
  const path = uniquePath(downloadPath(dir, item.getFilename()), exists, reserved)
  reserved.add(path) // held from now until `done`, since the file does not exist yet
  item.once?.('done', () => void reserved.delete(path))
  try {
    item.setSavePath(path) // setting a path is what keeps Electron from asking
  } catch (err) {
    reserved.delete(path)
    throw err
  }
  return path
}
