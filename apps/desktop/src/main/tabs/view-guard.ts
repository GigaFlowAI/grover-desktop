import { lookup } from 'node:dns/promises'
import { isPrivateAddress, refusedRequest } from '../../contracts/view-address'

// a view page's requests, held to the address rule. Electron
// keeps one `onBeforeRequest` listener per session, and a view page may share its session with the
// agent's work tabs (`persist:grover-tabs-me`), so each session gets one listener that looks up the
// request's page: a view page's every navigation, redirect and sub-resource is checked (the rule
// on its address, then every address its name resolves to); anything else passes untouched.
// Residual gap (in the phase file): a name that resolves again to a private address between this
// check and Chromium's own connect; closing it needs a filtering proxy on the partition.

/** What the guard needs of a session (Electron's `session.webRequest`, or a fake). */
export interface RequestSession {
  readonly webRequest: {
    onBeforeRequest(
      listener: (
        details: { url: string; webContentsId?: number },
        callback: (response: { cancel: boolean }) => void,
      ) => void,
    ): void
  }
}

export type Resolve = (host: string) => Promise<string[]>

const nodeResolve: Resolve = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address)

/** How long one name's answer is trusted. */
const DNS_TRUST_MS = 60_000

interface Guarded {
  readonly pages: Map<number, readonly string[]>
  /**
   * the session holds view pages only (an `ephemeral` partition): a request no page is
   * known for (a service or shared worker's) meets the rule too, with the last page's list.
   */
  only: boolean
  last: readonly string[]
}
const guarded = new WeakMap<object, Guarded>()
const names = new Map<string, { at: number; private: boolean }>()

/**
 * whether a view page may make this request. The rule on the address first; then every
 * address its host resolves to must be public (a name that doesn't resolve is refused).
 */
export async function mayRequest(
  url: string,
  blocked: readonly string[],
  resolve: Resolve = nodeResolve,
  now: number = Date.now(),
): Promise<boolean> {
  if (refusedRequest(url, blocked)) return false
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return true // data:, blob:, about: (allowed by the rule above)
  }
  if (!host || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[')) return true
  const known = names.get(host)
  if (known && now - known.at < DNS_TRUST_MS) return !known.private
  let addresses: string[]
  try {
    addresses = await resolve(host)
  } catch {
    addresses = []
  }
  const isPrivate = addresses.length === 0 || addresses.some(isPrivateAddress)
  names.set(host, { at: now, private: isPrivate })
  return !isPrivate
}

/**
 * holds one view page (by its `webContents` id) to the rule in its session; returns what
 * stops holding it (the page closed). The session's one listener is installed on first use.
 */
export function guardViewPage(
  session: RequestSession,
  webContentsId: number,
  blocked: readonly string[],
  resolve: Resolve = nodeResolve,
  opts: { readonly viewOnly?: boolean } = {},
): () => void {
  let g = guarded.get(session)
  if (!g) {
    const pages = new Map<number, readonly string[]>()
    const made: Guarded = { pages, only: opts.viewOnly === true, last: [...blocked] }
    g = made
    guarded.set(session, g)
    session.webRequest.onBeforeRequest((details, callback) => {
      const known =
        details.webContentsId === undefined ? undefined : pages.get(details.webContentsId)
      const page = known ?? (made.only ? made.last : undefined)
      if (!page) return callback({ cancel: false })
      void mayRequest(details.url, page, resolve).then(
        (ok) => callback({ cancel: !ok }),
        () => callback({ cancel: true }),
      )
    })
  }
  g.pages.set(webContentsId, [...blocked])
  g.last = [...blocked]
  const pages = g.pages
  return () => void pages.delete(webContentsId)
}
