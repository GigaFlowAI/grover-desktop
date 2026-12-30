import { shell, type WebContents } from 'electron'
import type { Log } from './log'
import {
  externalAllowed,
  locksNavigation,
  navigationVerdict,
  type TrustedOrigins,
} from './origins.rules'

// the navigation lock of the main view. A page or a
// redirect may go to the Grover origin; anything else, a vendor's sign-in included, is cancelled
// and, if it is `https:` or `mailto:`, opened in the system browser. Nothing else is ever handed to
// the system.

export function openExternal(url: string, log: Log): void {
  if (!externalAllowed(url)) return log('external_refused')
  void shell.openExternal(url).catch(() => log('external_failed'))
}

export function lockNavigation(wc: WebContents, t: TrustedOrigins, log: Log): void {
  const check = (e: { url: string; isMainFrame: boolean; preventDefault(): void }): void => {
    if (!locksNavigation(e)) return
    const verdict = navigationVerdict(e.url, t)
    if (verdict === 'allow') return
    e.preventDefault()
    log(verdict === 'external' ? 'nav_external' : 'nav_blocked')
    if (verdict === 'external') openExternal(e.url, log)
  }
  wc.on('will-navigate', check)
  wc.on('will-redirect', check)
}
