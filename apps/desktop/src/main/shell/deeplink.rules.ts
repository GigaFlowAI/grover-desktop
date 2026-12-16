// `grover://` links. Only `open?path=/…` and the pair link
// `pair?code=…&host=…&verifier=…` that `pair-start` makes; anything else is ignored
// (a foreign link). A link only navigates or starts pairing; the pairing itself is taken only
// after this app's own sign-in, for this build's host (`setup/setup.ts`).

export type DeepLink =
  | { readonly kind: 'open'; readonly path: string }
  | { readonly kind: 'pair'; readonly link: string }

const PAIR_CODE = /^[A-Za-z0-9_-]{4,128}$/
const PAIR_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/
const PAIR_HOST = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/
const PAIR_STATE = /^[A-Za-z0-9_-]{16,64}$/
// The API's link, plus the `state` of the app's own sign-in when it comes back from the browser.
const PAIR_KEYS = [
  ['code', 'host', 'verifier'].join(),
  ['code', 'host', 'state', 'verifier'].join(),
]
const BASE = 'https://path.invalid'

/** A path on the Grover origin: starts with one `/`, no authority, no backslash, no control byte. */
export function isSafePath(path: string): boolean {
  if (path.length > 2000 || !path.startsWith('/') || path.startsWith('//')) return false
  // eslint-disable-next-line no-control-regex
  if (path.includes('\\') || /[\u0000-\u001f\u007f]/.test(path)) return false
  try {
    return new URL(path, BASE).origin === BASE
  } catch {
    return false
  }
}

export function parseDeepLink(raw: string): DeepLink | null {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (u.protocol !== 'grover:' || u.username || u.password || u.port || u.hash) return null
  if (u.pathname !== '' && u.pathname !== '/') return null
  const keys = [...u.searchParams.keys()]
  if (u.hostname === 'pair' && PAIR_KEYS.includes([...keys].sort().join())) {
    const p = (k: string): string => u.searchParams.get(k) ?? ''
    const state = u.searchParams.get('state')
    return PAIR_CODE.test(p('code')) &&
      PAIR_HOST.test(p('host')) &&
      PAIR_VERIFIER.test(p('verifier')) &&
      (state === null || PAIR_STATE.test(state))
      ? { kind: 'pair', link: raw }
      : null
  }
  if (keys.length !== 1) return null
  if (u.hostname === 'open' && keys[0] === 'path') {
    const path = u.searchParams.get('path') ?? ''
    return isSafePath(path) ? { kind: 'open', path } : null
  }
  return null
}

/** Windows and Linux pass the link in the command line. */
export const deepLinkArg = (argv: readonly string[]): string | null =>
  argv.find((a) => a.startsWith('grover://')) ?? null
