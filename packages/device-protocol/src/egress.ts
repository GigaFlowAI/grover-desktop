// the one rule for where a running canvas app may connect, shared by both hosts' egress
// proxies (the desktop's per-session proxy in Electron main, and the box's proxy). It is an
// ALLOW-list of public unicast, not a block-list: an address passes only if it is IPv4 outside
// every block of the IANA IPv4 special-purpose registry (and multicast and 240/4), or IPv6 inside
// global unicast 2000::/3 and outside every block of the IANA IPv6 special-purpose registry there.
// IPv4 carried in IPv6 is decoded (mapped, compatible, NAT64 64:ff9b::/96 and the network's own
// NAT64 prefixes, 6to4 2002::/16) and checked as IPv4; Teredo is refused whatever it carries. The host's own addresses and on-link prefixes (`hostAddresses`, CIDRs the
// proxy reads live at each connection) are refused too. Names: `.local`, single-label and other
// non-public suffixes are refused before any lookup (VPN split DNS).
//
// Pure functions of strings, no Node built-in: the proxy resolves the name itself, calls
// `egressVerdict(addresses, hostAddresses)` and connects to the verdict's `address` only (no
// second lookup).

/** Step 5: the only destination ports, for `CONNECT` and absolute-form requests alike. */
export const EGRESS_PORTS: readonly number[] = [80, 443]

/** Step 6: per session, at once and per second (both directions together). */
export const EGRESS_LIMITS = { connections: 50, bytesPerSecond: 5_000_000 } as const

type Bytes = readonly number[]

/** A refused block: its CIDR and the registry's name for it. */
export interface EgressBlock {
  readonly cidr: string
  readonly name: string
}

/**
 * Every IPv4 block refused (IANA IPv4 Special-Purpose Address Registry, plus multicast and the
 * reserved 240/4). Blocks the registry marks globally reachable (192.0.0.9, AS112, AMT) are
 * refused too: an app has no reason to reach them, and the rule stays an allow-list.
 */
export const EGRESS_REFUSED_V4: readonly EgressBlock[] = [
  { cidr: '0.0.0.0/8', name: 'this network' },
  { cidr: '10.0.0.0/8', name: 'private (RFC 1918)' },
  { cidr: '100.64.0.0/10', name: 'shared address space (CGN)' },
  { cidr: '127.0.0.0/8', name: 'loopback' },
  { cidr: '169.254.0.0/16', name: 'link-local (cloud metadata)' },
  { cidr: '172.16.0.0/12', name: 'private (RFC 1918)' },
  { cidr: '192.0.0.0/24', name: 'IETF protocol assignments' },
  { cidr: '192.0.2.0/24', name: 'documentation (TEST-NET-1)' },
  { cidr: '192.31.196.0/24', name: 'AS112-v4' },
  { cidr: '192.52.193.0/24', name: 'AMT' },
  { cidr: '192.88.99.0/24', name: 'deprecated 6to4 relay anycast' },
  { cidr: '192.168.0.0/16', name: 'private (RFC 1918)' },
  { cidr: '192.175.48.0/24', name: 'direct delegation AS112' },
  { cidr: '198.18.0.0/15', name: 'benchmarking' },
  { cidr: '198.51.100.0/24', name: 'documentation (TEST-NET-2)' },
  { cidr: '203.0.113.0/24', name: 'documentation (TEST-NET-3)' },
  { cidr: '224.0.0.0/4', name: 'multicast' },
  { cidr: '240.0.0.0/4', name: 'reserved (and limited broadcast)' },
]

/** IPv6 is allowed only inside global unicast. Everything outside it is refused. */
export const EGRESS_GLOBAL_V6 = '2000::/3'

/**
 * The IPv6 blocks refused inside 2000::/3 (IANA IPv6 Special-Purpose Address Registry). 6to4
 * (2002::/16) is not here: it is decoded and its IPv4 checked. Outside 2000::/3 everything is
 * refused already (::, ::1, mapped and compatible forms, 64:ff9b:1::/48, 100::/64, ULA fc00::/7,
 * link-local fe80::/10, site-local fec0::/10, multicast ff00::/8), except IPv4-mapped and NAT64
 * 64:ff9b::/96, which are decoded.
 */
export const EGRESS_REFUSED_V6: readonly EgressBlock[] = [
  {
    cidr: '2001::/23',
    name: 'IETF protocol assignments (Teredo, ORCHID, benchmarking, AMT, AS112)',
  },
  { cidr: '2001:db8::/32', name: 'documentation' },
  { cidr: '2620:4f:8000::/48', name: 'direct delegation AS112' },
  { cidr: '3fff::/20', name: 'documentation' },
]

/** Why a destination is refused. */
export type EgressRefusal =
  | 'no-address' // the name resolved to nothing
  | 'timeout' // the check (its lookups) took too long
  | 'bad-address' // not an IP address in a form the rule reads
  | 'not-public' // outside the public unicast allow-list
  | 'embedded-not-public' // IPv4 carried in IPv6 that isn't public
  | 'host-address' // one of the host's own addresses or on-link prefixes
  | 'bad-name' // a name the proxy never resolves (`.local`, single-label, …)
  | 'port' // a port other than 80 or 443

/** The verdict: `address` is what the proxy connects to (IPv4-mapped IPv6 as plain IPv4). */
export type EgressVerdict =
  | { readonly ok: true; readonly address: string }
  | { readonly ok: false; readonly reason: EgressRefusal; readonly address: string | null }

// ---------------------------------------------------------------------------------------------
// Addresses

function parseV4(s: string): Bytes | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s)
  if (!m) return null
  const out: number[] = []
  for (const part of m.slice(1)) {
    // One spelling only: no leading zero (`010` is octal to some resolvers).
    if (part.length > 1 && part.startsWith('0')) return null
    const n = Number(part)
    if (n > 255) return null
    out.push(n)
  }
  return out
}

function hexGroups(part: string): number[] | null {
  if (part === '') return []
  const out: number[] = []
  for (const g of part.split(':')) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null
    out.push(parseInt(g, 16))
  }
  return out
}

function parseV6(s: string): Bytes | null {
  // No zone id (`fe80::1%en0`), no brackets, nothing but hex, colons and an IPv4 tail.
  if (!/^[0-9a-f:.]+$/i.test(s)) return null
  const lastColon = s.lastIndexOf(':')
  if (lastColon < 0) return null
  let head = s
  let tail: Bytes = []
  if (s.includes('.')) {
    const v4 = parseV4(s.slice(lastColon + 1))
    if (!v4) return null
    tail = v4
    head = s.slice(0, lastColon + 1)
    if (!head.endsWith('::')) head = head.slice(0, -1)
  }
  const want = 8 - tail.length / 2
  const dbl = head.indexOf('::')
  if (dbl !== head.lastIndexOf('::')) return null
  let groups: number[]
  if (dbl >= 0) {
    const left = hexGroups(head.slice(0, dbl))
    const right = hexGroups(head.slice(dbl + 2))
    if (!left || !right || left.length + right.length > want - 1) return null
    groups = [...left, ...new Array<number>(want - left.length - right.length).fill(0), ...right]
  } else {
    const all = hexGroups(head)
    if (!all || all.length !== want) return null
    groups = all
  }
  return [...groups.flatMap((g) => [g >> 8, g & 0xff]), ...tail]
}

/** An IP address's bytes (4 or 16), or null. Brackets around IPv6 are accepted. */
export function ipBytes(raw: string): Bytes | null {
  const s = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw
  return parseV4(s) ?? parseV6(s)
}

function formatBytes(b: Bytes): string {
  if (b.length === 4) return b.join('.')
  const groups: string[] = []
  for (let i = 0; i < 16; i += 2) groups.push((((b[i] ?? 0) << 8) | (b[i + 1] ?? 0)).toString(16))
  return groups.join(':')
}

interface Cidr {
  readonly bytes: Bytes
  readonly len: number
}

/** `addr/len` or a bare address (one host); null if malformed. */
export function parseCidr(raw: string): Cidr | null {
  const slash = raw.indexOf('/')
  const bytes = ipBytes(slash < 0 ? raw : raw.slice(0, slash))
  if (!bytes) return null
  const max = bytes.length * 8
  if (slash < 0) return { bytes, len: max }
  const lenText = raw.slice(slash + 1)
  if (!/^\d{1,3}$/.test(lenText)) return null
  const len = Number(lenText)
  return len > max ? null : { bytes, len }
}

function inCidr(b: Bytes, c: Cidr): boolean {
  if (b.length !== c.bytes.length) return false
  for (let bit = 0; bit < c.len; bit++) {
    const i = bit >> 3
    const mask = 0x80 >> (bit & 7)
    if (((b[i] ?? 0) & mask) !== ((c.bytes[i] ?? 0) & mask)) return false
  }
  return true
}

const cidrs = (blocks: readonly EgressBlock[]): Cidr[] =>
  blocks.map((b) => {
    const c = parseCidr(b.cidr)
    if (!c) throw new Error(`egress: bad block ${b.cidr}`)
    return c
  })
const REFUSED_V4 = cidrs(EGRESS_REFUSED_V4)
const REFUSED_V6 = cidrs(EGRESS_REFUSED_V6)
const GLOBAL_V6 = parseCidr(EGRESS_GLOBAL_V6) as Cidr
const MAPPED = parseCidr('::ffff:0:0/96') as Cidr
const COMPATIBLE = parseCidr('::/96') as Cidr
const NAT64 = parseCidr('64:ff9b::/96') as Cidr
const SIX_TO_FOUR = parseCidr('2002::/16') as Cidr
const TEREDO = parseCidr('2001::/32') as Cidr

const v4Public = (b: Bytes): boolean => !REFUSED_V4.some((c) => inCidr(b, c))

/**
 * The IPv4 an IPv6 address carries, or null: mapped `::ffff:a.b.c.d`, compatible `::a.b.c.d`,
 * NAT64 `64:ff9b::a.b.c.d`, 6to4 `2002:aabb:ccdd::` and Teredo's client (the last 32 bits,
 * inverted).
 */
export function embeddedIpv4(raw: string): string | null {
  const b = ipBytes(raw)
  if (!b || b.length !== 16) return null
  if (inCidr(b, MAPPED) || inCidr(b, NAT64)) return formatBytes(b.slice(12))
  // `::` and `::1` are themselves, not IPv4 0.0.0.0 / 0.0.0.1.
  if (inCidr(b, COMPATIBLE))
    return b.slice(12, 15).every((x) => x === 0) ? null : formatBytes(b.slice(12))
  if (inCidr(b, SIX_TO_FOUR)) return formatBytes(b.slice(2, 6))
  if (inCidr(b, TEREDO)) return formatBytes(b.slice(12).map((x) => x ^ 0xff))
  return null
}

/**
 * Whether one address is public unicast (steps 1 and 2), ignoring the host's own addresses.
 * Teredo (2001::/32) is refused whatever client it carries: it sits in IETF protocol assignments.
 */
export function ipPublic(raw: string): boolean {
  return addressRefusal(raw, [], []) === null
}

function addressRefusal(
  raw: string,
  host: readonly Cidr[],
  nat64: readonly Cidr[],
): EgressRefusal | null {
  const b = ipBytes(raw)
  if (!b) return 'bad-address'
  const own = (x: Bytes) => host.some((c) => inCidr(x, c))
  if (b.length === 4) return !v4Public(b) ? 'not-public' : own(b) ? 'host-address' : null
  // The network's own NAT64 prefix (RFC 7050): a /96 carries IPv4 in its last 32 bits, checked
  // as IPv4; any other length is refused whole (fails closed).
  const local = nat64.find((c) => inCidr(b, c))
  if (local) {
    if (local.len !== 96) return 'not-public'
    const v4 = b.slice(12)
    return !v4Public(v4) ? 'embedded-not-public' : own(v4) || own(b) ? 'host-address' : null
  }
  // IPv4-mapped is IPv4 on the wire: checked as IPv4 only.
  if (inCidr(b, MAPPED)) {
    const v4 = b.slice(12)
    return !v4Public(v4) ? 'embedded-not-public' : own(v4) || own(b) ? 'host-address' : null
  }
  const embedded = embeddedIpv4(raw)
  const v4 = embedded === null ? null : (ipBytes(embedded) as Bytes)
  if (v4 && !v4Public(v4)) return 'embedded-not-public'
  if (inCidr(b, NAT64)) return own(b) || (v4 && own(v4)) ? 'host-address' : null
  if (!inCidr(b, GLOBAL_V6) || REFUSED_V6.some((c) => inCidr(b, c))) return 'not-public'
  return own(b) || (v4 && own(v4)) ? 'host-address' : null
}

/** The address as the proxy dials it: IPv4-mapped IPv6 as plain IPv4; null if not an address. */
export function dialAddress(raw: string): string | null {
  const b = ipBytes(raw)
  if (!b) return null
  return b.length === 16 && inCidr(b, MAPPED) ? formatBytes(b.slice(12)) : formatBytes(b)
}

/**
 * Steps 1–3: the verdict on every address a name resolved to (or one literal). Refused if there
 * is none, or if ANY of them isn't public unicast, carries a non-public IPv4, or is one of the
 * host's own addresses or on-link prefixes (`hostAddresses`: CIDRs or bare addresses; a malformed
 * one refuses everything, failing closed). `nat64Prefixes`: the network's own NAT64 prefixes as
 * CIDRs (discovered with `ipv4only.arpa`, RFC 7050), decoded like 64:ff9b::/96. Allowed: the first
 * address, to dial as given.
 */
export function egressVerdict(
  addresses: readonly string[],
  hostAddresses: readonly string[],
  nat64Prefixes: readonly string[] = [],
): EgressVerdict {
  const host: Cidr[] = []
  const nat64: Cidr[] = []
  for (const [list, out] of [
    [hostAddresses, host],
    [nat64Prefixes, nat64],
  ] as const)
    for (const raw of list) {
      const c = parseCidr(raw)
      if (!c) return { ok: false, reason: 'bad-address', address: raw }
      out.push(c)
    }
  if (addresses.length === 0) return { ok: false, reason: 'no-address', address: null }
  for (const a of addresses) {
    const reason = addressRefusal(a, host, nat64)
    if (reason) return { ok: false, reason, address: a }
  }
  return { ok: true, address: dialAddress(addresses[0] as string) as string }
}

/** `egressVerdict(...).ok`. */
export function egressAllowed(
  addresses: readonly string[],
  hostAddresses: readonly string[],
  nat64Prefixes: readonly string[] = [],
): boolean {
  return egressVerdict(addresses, hostAddresses, nat64Prefixes).ok
}

// ---------------------------------------------------------------------------------------------
// Names (step 4)

/**
 * Suffixes never resolved: mDNS and special-use names (RFC 6761, RFC 6762, RFC 9476), reverse
 * zones, and the private TLDs VPN split DNS uses.
 */
export const EGRESS_REFUSED_SUFFIXES: readonly string[] = [
  'local',
  'localhost',
  'localdomain',
  'internal',
  'intranet',
  'private',
  'corp',
  'home',
  'lan',
  'arpa',
  'test',
  'invalid',
  'example',
  'onion',
  'alt',
]

/**
 * Step 4: a name the proxy may resolve, in its one spelling (lower case, no trailing dot), or
 * null: single-label names, refused suffixes, a numeric last label (`127.1`, `0x7f.0.0.1`: some
 * resolvers read those as IPv4), anything but letters, digits, `-` and `_` in labels of 1–63, over
 * 253 characters. IP literals aren't names: read them with `egressTarget`.
 */
export function egressName(raw: string): string | null {
  let s = raw.toLowerCase()
  if (s.endsWith('.')) s = s.slice(0, -1)
  if (s.length === 0 || s.length > 253) return null
  const labels = s.split('.')
  if (labels.length < 2) return null
  if (labels.some((l) => !/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(l))) return null
  const last = labels[labels.length - 1] as string
  if (/^[0-9]+$/.test(last) || /^0x[0-9a-f]*$/.test(last)) return null
  if (EGRESS_REFUSED_SUFFIXES.includes(last)) return null
  return s
}

/** A destination host as a client named it: an IP literal, a name to resolve, or refused. */
export type EgressTarget =
  | { readonly kind: 'address'; readonly address: string }
  | { readonly kind: 'name'; readonly name: string }
  | { readonly kind: 'refused' }

/**
 * Reads a `CONNECT` authority's or URL's host: `[v6]` and dotted IPv4 are literals (no lookup);
 * anything else must pass `egressName`.
 */
export function egressTarget(host: string): EgressTarget {
  if (host.startsWith('[')) {
    const inner = host.endsWith(']') ? host.slice(1, -1) : ''
    return parseV6(inner) ? { kind: 'address', address: inner.toLowerCase() } : { kind: 'refused' }
  }
  if (parseV4(host)) return { kind: 'address', address: host }
  const name = egressName(host)
  return name ? { kind: 'name', name } : { kind: 'refused' }
}

/** Step 5: 80 and 443 only. */
export function egressPortAllowed(port: number): boolean {
  return EGRESS_PORTS.includes(port)
}
