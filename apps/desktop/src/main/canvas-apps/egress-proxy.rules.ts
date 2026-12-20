import {
  EGRESS_LIMITS,
  egressPortAllowed,
  egressTarget,
  egressVerdict,
  ipBytes,
  type EgressVerdict,
} from '@grover/device-protocol'

// the pure part of the desktop's per-session egress proxy. The proxy (egress-proxy.ts)
// reads a request with these, asks `egressVerdict` from @grover/device-protocol (the allow-list
// both hosts share) and connects to the verdict's address only.

/** The user name in the proxy URL; the password is the session's secret. */
export const EGRESS_PROXY_USER = 'grover'

/** How long a dial to an upstream may take before the client gets 502. */
export const EGRESS_CONNECT_TIMEOUT_MS = 10_000

/**
 * The env the app gets: Node (with `NODE_USE_ENV_PROXY=1`), npm and most HTTP clients read these
 * and send `Proxy-Authorization` from the URL's user and password. `NO_PROXY` is cleared so an
 * inherited one can't send anything around the proxy (the seatbelt profile would drop it anyway).
 */
export function egressProxyEnv(port: number, secret: string): Record<string, string> {
  const url = `http://${EGRESS_PROXY_USER}:${secret}@127.0.0.1:${port}`
  return {
    HTTP_PROXY: url,
    HTTPS_PROXY: url,
    http_proxy: url,
    https_proxy: url,
    NO_PROXY: '',
    no_proxy: '',
    NODE_USE_ENV_PROXY: '1',
  }
}

/** Whether a `Proxy-Authorization` header carries the session's secret (Basic, any user). */
export function proxyAuthorized(header: string | undefined, secret: string): boolean {
  if (!header || secret.length === 0) return false
  const m = /^basic\s+([A-Za-z0-9+/=_-]+)\s*$/i.exec(header)
  if (!m) return false
  const decoded = Buffer.from(m[1] as string, 'base64').toString('utf8')
  const colon = decoded.indexOf(':')
  if (colon < 0) return false
  const given = decoded.slice(colon + 1)
  // Constant time in the secret's length.
  let diff = given.length ^ secret.length
  for (let i = 0; i < secret.length; i++) diff |= (given.charCodeAt(i) || 0) ^ secret.charCodeAt(i)
  return diff === 0
}

/** Why the proxy refuses before dialing, with the status it answers. */
export type ProxyRefusal =
  | { readonly status: 400; readonly reason: 'bad-request' | 'origin-form' | 'userinfo' }
  | { readonly status: 403; readonly reason: 'port' | 'bad-name' | 'scheme' | 'host-mismatch' }

export interface ProxyTarget {
  /** The host as named (name, dotted IPv4 or `[v6]`), for the lookup and the upstream `Host`. */
  readonly host: string
  readonly port: number
  /** Absolute-form only: the path and query sent upstream (origin-form). */
  readonly path: string
  /** Absolute-form only: the `Host` header sent upstream. */
  readonly hostHeader: string
}

type Read =
  { readonly ok: true; readonly target: ProxyTarget } | ({ readonly ok: false } & ProxyRefusal)

const PORT = /^[0-9]{1,5}$/
// eslint-disable-next-line no-control-regex
const UNSAFE_AUTHORITY = /[\s\u0000-\u001f\u007f/?#@\\%]/
// eslint-disable-next-line no-control-regex
const UNSAFE_PATH = /[\s\u0000-\u001f\u007f]/

function splitAuthority(authority: string): { host: string; port: string | null } | null {
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']')
    if (end < 0) return null
    const rest = authority.slice(end + 1)
    if (rest !== '' && !rest.startsWith(':')) return null
    return { host: authority.slice(0, end + 1), port: rest === '' ? null : rest.slice(1) }
  }
  const colon = authority.lastIndexOf(':')
  if (colon !== authority.indexOf(':')) return null // a bare IPv6 or junk
  return colon < 0
    ? { host: authority, port: null }
    : { host: authority.slice(0, colon), port: authority.slice(colon + 1) }
}

/** Step 5: a port of 80 or 443 only, in one spelling. */
function readPort(raw: string | null, fallback: number | null): number | null {
  if (raw === null) return fallback
  if (!PORT.test(raw) || (raw.length > 1 && raw.startsWith('0'))) return null
  return Number(raw)
}

/** A `CONNECT host:port` target: the port is required and must be 80 or 443. */
export function connectTarget(authority: string): Read {
  if (authority.length === 0 || authority.length > 300 || UNSAFE_AUTHORITY.test(authority))
    return { ok: false, status: 400, reason: 'bad-request' }
  const parts = splitAuthority(authority)
  if (!parts || parts.host === '') return { ok: false, status: 400, reason: 'bad-request' }
  const port = readPort(parts.port, null)
  if (port === null) return { ok: false, status: 400, reason: 'bad-request' }
  if (!egressPortAllowed(port)) return { ok: false, status: 403, reason: 'port' }
  if (egressTarget(parts.host).kind === 'refused')
    return { ok: false, status: 403, reason: 'bad-name' }
  return { ok: true, target: { host: parts.host.toLowerCase(), port, path: '', hostHeader: '' } }
}

/**
 * An absolute-form request target (`GET http://host[:port]/path`), with the request's `Host`
 * header. `http:` only (TLS goes through `CONNECT`); no user info; the port 80 or 443; a `Host`
 * header, when sent, must name the same host and port (step 7): otherwise a virtual host on the
 * checked address could be reached under another name.
 */
export function absoluteTarget(rawUrl: string, hostHeader: string | undefined): Read {
  if (rawUrl.startsWith('/') || rawUrl === '*')
    return { ok: false, status: 400, reason: 'origin-form' }
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^#]*)$/i.exec(rawUrl)
  if (!m) return { ok: false, status: 400, reason: 'bad-request' }
  const [, scheme, authority, rest] = m as unknown as [string, string, string, string]
  if (scheme.toLowerCase() !== 'http') return { ok: false, status: 403, reason: 'scheme' }
  if (authority.includes('@')) return { ok: false, status: 400, reason: 'userinfo' }
  const target = readAuthority(authority)
  if (!target.ok) return target
  if (hostHeader !== undefined) {
    const h = readAuthority(hostHeader)
    if (!h.ok || h.host !== target.host || h.port !== target.port)
      return { ok: false, status: 403, reason: 'host-mismatch' }
  }
  if (UNSAFE_PATH.test(rest)) return { ok: false, status: 400, reason: 'bad-request' }
  const path =
    rest === '' ? '/' : rest.startsWith('/') ? rest : rest.startsWith('?') ? `/${rest}` : null
  if (path === null) return { ok: false, status: 400, reason: 'bad-request' }
  return {
    ok: true,
    target: {
      host: target.host,
      port: target.port,
      path,
      hostHeader: target.port === 80 ? target.host : `${target.host}:${target.port}`,
    },
  }
}

function readAuthority(
  authority: string,
): { ok: true; host: string; port: number } | ({ ok: false } & ProxyRefusal) {
  if (authority.length === 0 || authority.length > 300 || UNSAFE_AUTHORITY.test(authority))
    return { ok: false, status: 400, reason: 'bad-request' }
  const parts = splitAuthority(authority)
  if (!parts || parts.host === '') return { ok: false, status: 400, reason: 'bad-request' }
  const port = readPort(parts.port, 80)
  if (port === null) return { ok: false, status: 400, reason: 'bad-request' }
  if (!egressPortAllowed(port)) return { ok: false, status: 403, reason: 'port' }
  const host = parts.host.toLowerCase().replace(/\.$/, '')
  if (egressTarget(host).kind === 'refused') return { ok: false, status: 403, reason: 'bad-name' }
  return { ok: true, host, port }
}

/**
 * Steps 1–4 for one connection: the target read again and its name resolved now (`resolve` is
 * called for names only, never for an IP literal), then the shared allow-list with the host's
 * addresses as read now. The verdict's `address` is the one to dial.
 */
export interface CheckEnv {
  /** Every address a name resolves to; a failure is no address. */
  readonly resolve: (name: string) => Promise<readonly string[]>
  /** The host's own addresses and on-link prefixes, read now. */
  readonly hostAddresses: () => readonly string[]
  /** The network's own NAT64 prefixes (RFC 7050), as CIDRs. */
  readonly nat64Prefixes: () => Promise<readonly string[]>
}

export async function checkTarget(
  host: string,
  port: number,
  env: CheckEnv,
): Promise<EgressVerdict> {
  if (!egressPortAllowed(port)) return { ok: false, reason: 'port', address: null }
  const t = egressTarget(host)
  if (t.kind === 'refused') return { ok: false, reason: 'bad-name', address: null }
  let addresses: readonly string[]
  if (t.kind === 'address') addresses = [t.address]
  else {
    try {
      addresses = await env.resolve(t.name)
    } catch {
      addresses = []
    }
  }
  let nat64: readonly string[]
  try {
    nat64 = await env.nat64Prefixes()
  } catch {
    nat64 = []
  }
  return egressVerdict(addresses, env.hostAddresses(), nat64)
}

/** One entry of `os.networkInterfaces()`. */
export interface InterfaceAddress {
  readonly address: string
  readonly netmask: string
  readonly cidr?: string | null
}

/**
 * A global IPv6 address of the Mac stands for its whole site (a site delegated a /48 keeps its other
 * /56s reachable: a stated limit): routers get a /56 (or wider) and hand
 * out several /64s (guest, IoT, a second router), and a DHCPv6 address may say /128. So each is
 * refused at /56 at least.
 */
export const EGRESS_SITE_V6_PREFIX = 56

/**
 * Step 3: the Mac's own addresses as on-link prefixes (`address/len`), from
 * `os.networkInterfaces()`; global IPv6 widened to its site (`EGRESS_SITE_V6_PREFIX`). A netmask
 * that isn't one run of ones (or can't be read) refuses the whole family (fails closed). An
 * address that can't be read (a zone id) is skipped: only link-local carries one, refused anyway.
 */
export function hostPrefixes(
  interfaces: Readonly<Record<string, readonly InterfaceAddress[] | undefined>>,
): string[] {
  const out: string[] = []
  for (const list of Object.values(interfaces))
    for (const a of list ?? []) {
      const bytes = ipBytes(a.address)
      if (!bytes) continue
      let len = maskLength(a.netmask, bytes.length)
      const globalV6 = bytes.length === 16 && ((bytes[0] ?? 0) & 0xe0) === 0x20
      if (len !== null && globalV6) len = Math.min(len, EGRESS_SITE_V6_PREFIX)
      out.push(len === null ? (bytes.length === 4 ? '0.0.0.0/0' : '::/0') : `${a.address}/${len}`)
      // The address itself too, in case the prefix is wider than the family (never, but cheap).
      out.push(a.address)
    }
  return out
}

function maskLength(netmask: string, size: number): number | null {
  const b = ipBytes(netmask)
  if (!b || b.length !== size) return null
  let len = 0
  let ended = false
  for (const byte of b)
    for (let bit = 7; bit >= 0; bit--) {
      const one = (byte >> bit) & 1
      if (one && ended) return null
      if (one) len++
      else ended = true
    }
  return len
}

/** Headers never forwarded either way: hop-by-hop, the proxy's own, and any `Connection` names. */
const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-authorization',
  'proxy-authenticate',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
]

/**
 * The headers sent on (a request upstream, or a response back): hop-by-hop ones dropped, and so the
 * secret (`Proxy-Authorization`) never leaves the Mac. The request's `Host` is the proxy's.
 */
export function forwardHeaders(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
): Record<string, string | string[]> {
  const named = String(headers['connection'] ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  const out: Record<string, string | string[]> = {}
  for (const [k, v] of Object.entries(headers)) {
    const key = k.toLowerCase()
    if (v === undefined || HOP_BY_HOP.includes(key) || named.includes(key)) continue
    out[key] = typeof v === 'string' ? v : [...v]
  }
  return out
}

/** The per-session byte budget (step 6): a token bucket of one second's worth, shared both ways. */
export interface Bucket {
  readonly tokens: number
  readonly at: number
}

export const fullBucket = (now: number, rate: number = EGRESS_LIMITS.bytesPerSecond): Bucket => ({
  tokens: rate,
  at: now,
})

/**
 * Takes `bytes` from the bucket at `now`: the new bucket and how long to hold the bytes back
 * (0 within budget). Debt carries over, so the average stays at `rate` across all connections.
 */
export function bucketTake(
  b: Bucket,
  now: number,
  bytes: number,
  rate: number = EGRESS_LIMITS.bytesPerSecond,
): { bucket: Bucket; waitMs: number } {
  const refilled = Math.min(rate, b.tokens + (Math.max(0, now - b.at) / 1000) * rate)
  const tokens = refilled - bytes
  return {
    bucket: { tokens, at: now },
    waitMs: tokens >= 0 ? 0 : Math.ceil((-tokens / rate) * 1000),
  }
}

/** Step 6: whether one more upstream connection may open. */
export const underConnectionCap = (open: number): boolean => open < EGRESS_LIMITS.connections

/** The status a refused verdict answers: policy refusals 403, a name that resolved to nothing 502. */
export const verdictStatus = (v: EgressVerdict): 200 | 403 => (v.ok ? 200 : 403)

/**
 * The network's NAT64 prefixes from the AAAA answers for `ipv4only.arpa` (RFC 7050): an answer
 * ending in 192.0.0.170 or .171 gives its /96; any other layout refuses the answer's /32 whole.
 */
export function nat64FromAnswers(answers: readonly string[]): string[] {
  const out: string[] = []
  for (const a of answers) {
    const b = ipBytes(a)
    if (!b || b.length !== 16) continue
    const tail = b.slice(12)
    const wellKnown =
      tail[0] === 192 && tail[1] === 0 && tail[2] === 0 && (tail[3] === 170 || tail[3] === 171)
    out.push(`${a}/${wellKnown ? 96 : 32}`)
  }
  return [...new Set(out)]
}

/**
 * The upstream request's headers: hop-by-hop dropped, `Host` the target's; a body the client sent
 * chunked goes on chunked (Node sends a GET's or DELETE's body raw otherwise, which an upstream
 * would read as a second request).
 */
export function upstreamRequestHeaders(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
  hostHeader: string,
): Record<string, string | string[]> {
  return {
    ...forwardHeaders(headers),
    host: hostHeader,
    ...(headers['transfer-encoding'] !== undefined ? { 'transfer-encoding': 'chunked' } : {}),
  }
}
