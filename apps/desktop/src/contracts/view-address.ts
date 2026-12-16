// the address rule of Grover's view, mirrored on the
// desktop. Copied from `refusedAddress` in the server's view-sessions `browser-host.ts` (a
// copy, never an import across apps), and checked against the protocol's shared cases
// (`fixtures/1.3/addresses.json`) by `main/device/view/address.rules.spec.ts`, so the two cannot
// drift. The desktop runs it on every navigation, redirect and sub-resource of a view page, and
// also refuses a name that resolves to a private address (this browser is on the person's own
// network). Pure: no imports.

const PRIVATE_V4 = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, // carrier-grade NAT
  /^2(2[4-9]|[3-5]\d)\./, // multicast and reserved
]

/**
 * why an address may not be opened in a view page, or null. Only `https:`
 * (`about:blank` is the empty page); no loopback, link-local, private or internal name, and none
 * of `blocked` (Grover's own hosts) or their subdomains.
 */
export function refusedAddress(
  url: string,
  blocked: readonly string[] = [],
): 'refused_address' | null {
  if (url === 'about:blank') return null
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return 'refused_address'
  }
  if (u.protocol !== 'https:') return 'refused_address'
  if (u.username || u.password) return 'refused_address'
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!host) return 'refused_address'
  if (host.startsWith('[')) {
    const inner = host.slice(1, -1)
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(inner)
    if (mapped) return refusedAddress(`https://${mapped[1]}/`, blocked)
    return 'refused_address'
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    return PRIVATE_V4.some((p) => p.test(host)) ? 'refused_address' : null
  }
  if (!host.includes('.')) return 'refused_address'
  if (/\.(local|localhost|internal|lan|home|corp|intranet)$/.test(host)) return 'refused_address'
  for (const b of blocked) {
    const bh = b.toLowerCase()
    if (host === bh || host.endsWith(`.${bh}`)) return 'refused_address'
  }
  return null
}

/**
 * a request a view page makes (a redirect, a sub-resource). The page's own inline data
 * (`data:`, `blob:`, `about:`) stays in the page; a secure web socket is held to the rule like
 * `https:`; anything else follows `refusedAddress`.
 */
export function refusedRequest(
  url: string,
  blocked: readonly string[] = [],
): 'refused_address' | null {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase()
  if (scheme === 'data' || scheme === 'blob' || scheme === 'about') return null
  if (scheme === 'wss') return refusedAddress(`https:${url.slice(4)}`, blocked)
  return refusedAddress(url, blocked)
}

/**
 * true when a resolved address is not on the public internet: IPv4 private, loopback,
 * link-local, carrier-grade NAT, multicast or unspecified; IPv6 loopback, unspecified,
 * unique-local, link-local, or an IPv4 inside one. A name that resolves to any such address is
 * refused.
 */
export function isPrivateAddress(ip: string): boolean {
  const a = ip.toLowerCase().replace(/^\[|\]$/g, '')
  if (/^\d+\.\d+\.\d+\.\d+$/.test(a)) return PRIVATE_V4.some((p) => p.test(a))
  if (!a.includes(':')) return true // not an address at all: never trusted
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a)
  if (mapped) return isPrivateAddress(mapped[1] ?? '')
  if (a === '::' || a === '::1') return true
  const first = parseInt(a.split(':')[0] || '0', 16)
  if ((first & 0xfe00) === 0xfc00) return true // fc00::/7 unique-local
  if ((first & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true // multicast
  return false
}
