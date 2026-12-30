import type { WebContents } from 'electron'
import type { Log } from './log'
import { openExternal } from './navigation'
import { openVerdict } from './origins.rules'

// `window.open` from the main view. An `https:` or `mailto:`
// URL opens in the system browser; the rest is dropped. The app never opens a window of its own for
// a page: a vendor's sign-in is the person's browser's.

export function attachPopups(main: WebContents, log: Log): void {
  main.setWindowOpenHandler(({ url }) => {
    const verdict = openVerdict(url)
    log(`popup_${verdict}`)
    if (verdict === 'external') openExternal(url, log)
    return { action: 'deny' }
  })
}
