// which origins the shell trusts and what
// it does with a URL it did not expect. Pure: no Electron, so a plain spec covers every verdict.

import { PLATFORM_ORIGIN } from '../../../build/flavour.cjs'

/** the origin is a build constant; a release build's is the Grover platform. */
export const GROVER_ORIGIN = PLATFORM_ORIGIN

/** the identity providers the main view may visit while signing in. */
export const OAUTH_ORIGINS: readonly string[] = [
  'https://accounts.google.com',
  'https://login.microsoftonline.com',
  'https://appleid.apple.com',
  'https://accounts.intuit.com',
  'https://appcenter.intuit.com',
]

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

/** extra OAuth origins (a test's fixture provider) are read only when not packaged. */
export function resolveOauthOrigins(
  isPackaged: boolean,
  env: Readonly<Record<string, string | undefined>>,
): readonly string[] {
  if (isPackaged) return OAUTH_ORIGINS
  const extra = (env['GROVER_DESKTOP_OAUTH_ORIGINS'] ?? '')
    .split(',')
    .map((s) => originOf(s.trim()))
    .filter((o): o is string => o !== null)
  return [...OAUTH_ORIGINS, ...extra]
}

export interface TrustedOrigins {
  readonly origin: string
  readonly oauth: readonly string[]
}

export const isGroverUrl = (url: string, t: TrustedOrigins): boolean => originOf(url) === t.origin
export const isOauthUrl = (url: string, t: TrustedOrigins): boolean => {
  const o = originOf(url)
  return o !== null && t.oauth.includes(o)
}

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

/** `will-navigate` and `will-redirect` of the main view. */
export function navigationVerdict(url: string, t: TrustedOrigins): NavVerdict {
  if (isGroverUrl(url, t) || isOauthUrl(url, t)) return 'allow'
  return externalAllowed(url) ? 'external' : 'block'
}

export type OpenVerdict = 'oauth' | 'external' | 'block'

/** `window.open` from the main view. */
export function windowOpenVerdict(url: string, t: TrustedOrigins): OpenVerdict {
  if (isOauthUrl(url, t)) return 'oauth'
  return externalAllowed(url) ? 'external' : 'block'
}

export type PopupVerdict = 'hand-back' | 'allow' | 'block'

/** where the OAuth child window may go; landing on Grover hands the URL to the main view. */
export function popupVerdict(url: string, t: TrustedOrigins): PopupVerdict {
  if (isGroverUrl(url, t)) return 'hand-back'
  return isOauthUrl(url, t) ? 'allow' : 'block'
}
