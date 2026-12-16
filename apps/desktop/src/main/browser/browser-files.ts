import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BROWSER_TABS_FILE, type BrowserStoreFiles } from './browser-store'

// the saved tabs' file on disk. No Electron: the
// shell hands it the user-data folder, a spec a temporary one.

/**
 * `browser-tabs.json` in the user-data folder, written whole then renamed into place, read
 * and written by this user only (0600). A failed rename leaves no `.tmp` behind.
 */
export function userDataFiles(dir: string): BrowserStoreFiles {
  const file = join(dir, BROWSER_TABS_FILE)
  const tmp = `${file}.tmp`
  return {
    read() {
      try {
        return readFileSync(file, 'utf8')
      } catch {
        return null
      }
    },
    write(text) {
      mkdirSync(dir, { recursive: true })
      try {
        writeFileSync(tmp, text, { mode: 0o600 })
        chmodSync(tmp, 0o600) // a .tmp an older run left keeps its mode otherwise
        renameSync(tmp, file)
      } catch (e) {
        rmSync(tmp, { force: true })
        throw e
      }
    },
    remove() {
      rmSync(tmp, { force: true })
      rmSync(file, { force: true })
    },
  }
}
