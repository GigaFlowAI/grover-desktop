// which origins the shell trusts and what
// it does with a URL it did not expect. Pure: no Electron, so a plain spec covers every verdict.

import { PLATFORM_ORIGIN } from '../../../build/flavour.cjs'

/** the origin is a build constant; a release build's is the Grover platform. */
export const GROVER_ORIGIN = PLATFORM_ORIGIN

export const originOf = (url: string): string | null => {
  try {
    const o = new URL(url).origin
    return o === 'null' ? null : o
  } catch {
    return null
  }
}

/**
 * `GROVER_DESKTOP_ORIGIN` counts only when the app is not packaged; a bad value is ignored.
 * Otherwise the origin the build was fixed to (`built`, the dev build's local host).
 */
export function resolveOrigin(
  isPackaged: boolean,
  env: Readonly<Record<string, string | undefined>>,
  built: string = GROVER_ORIGIN,
): string {
  const wanted = isPackaged ? undefined : env['GROVER_DESKTOP_ORIGIN']
  const o = wanted ? originOf(wanted) : null
  return o && /^https?:\/\//.test(o) ? o : built
}

export interface TrustedOrigins {
  readonly origin: string
}

export const isGroverUrl = (url: string, t: TrustedOrigins): boolean => originOf(url) === t.origin

/** the only schemes the shell hands to the system. */
export function externalAllowed(url: string): boolean {
  try {
    const p = new URL(url).protocol
    return p === 'https:' || p === 'mailto:'
  } catch {
    return false
  }
}

/**
 * the lock is on the view's own page. Electron tells
 * `will-redirect` of its frames too: a repo's live preview is framed through Grover's open route,
 * which redirects to the preview's own hostname, and the app may redirect within itself. Where a
 * frame may go is the page's `frame-src`, which Chromium applies to each redirect.
 */
export const locksNavigation = (e: { readonly isMainFrame: boolean }): boolean => e.isMainFrame

export type NavVerdict = 'allow' | 'external' | 'block'

/**
 * `will-navigate` and `will-redirect` of the main view. Only Grover's own pages stay: a
 * vendor's sign-in goes to the system browser from its first page. No list of vendors' origins can
 * hold one: mid-sign-in Google moves through hosts of its own (`accounts.youtube.com`), and a page
 * opened part-way in another browser, without the cookies of the first, is refused (400).
 */
export function navigationVerdict(url: string, t: TrustedOrigins): NavVerdict {
  return isGroverUrl(url, t) ? 'allow' : openVerdict(url)
}

export type OpenVerdict = 'external' | 'block'

/** `window.open` from the main view: the system browser, or nothing. */
export const openVerdict = (url: string): OpenVerdict =>
  externalAllowed(url) ? 'external' : 'block'
