// the one rule for a person's address. `open`
// and `navigate` take http(s) only; a bare host (`docs.example.com`) gets `https://`; anything
// else is `invalid` and the field says "Type a web address". Pure, no imports. The main process
// applies it (authoritative); the web app keeps a copy to word its field
// (`group-canvas/browser-address.rules.ts`, the same cases in both specs).

export const BROWSER_URL_MAX = 2000

/** Schemes that are named, so `javascript:` or `file:` is never read as a host with a port. */
const REFUSED_SCHEME =
  /^(javascript|data|file|about|blob|view-source|chrome|devtools|grover|mailto|tel|ftp|ws|wss|vbscript):/i

/** The URL to load for what the person typed or a page asked for, or null when it is not a web address. */
export function browserAddress(raw: string): string | null {
  const text = raw.trim()
  if (text === '' || text.length > BROWSER_URL_MAX || /\s/.test(text)) return null
  if (REFUSED_SCHEME.test(text)) return null
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text)
  if (hasScheme && !/^https?:\/\//i.test(text)) return null
  let u: URL
  try {
    u = new URL(hasScheme ? text : `https://${text}`)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (u.username !== '' || u.password !== '') return null
  const host = u.hostname
  // A real host: a dotted name, `localhost`, or an address; not a single word like `hello`.
  if (!(host.includes('.') || host === 'localhost' || host.startsWith('['))) return null
  const href = u.href
  return href.length > BROWSER_URL_MAX ? null : href
}
