import { randomBytes } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { connect as netConnect } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { Log } from '../compose'
import type { EgressProxyDeps } from './egress-proxy'
import { hostPrefixes, nat64FromAnswers } from './egress-proxy.rules'

// the egress proxy's
// dependencies on a real Mac.

/** How long a discovered NAT64 prefix is trusted. */
const NAT64_TRUST_MS = 60_000

/**
 * The real Mac: c-ares queries for A and AAAA of the absolute name (not `getaddrinfo`: no thread
 * pool a hostile app's slow names could fill, no search domains, no mDNS or `/etc/hosts`, no
 * NAT64 synthesis); `os.networkInterfaces()`; `net.connect` to an IP only.
 */
export function nodeEgressDeps(log: Log): EgressProxyDeps {
  // A resolver per lookup: c-ares reads the Mac's DNS servers when it is made, and the Mac changes
  // networks (Wi-Fi, VPN, wake). Two tries of 1 s fit inside the proxy's 5 s check deadline.
  const resolver = () => new Resolver({ timeout: 1_000, tries: 2 })
  const absolute = (name: string) => (name.endsWith('.') ? name : `${name}.`)
  let nat64: { at: number; prefixes: Promise<readonly string[]> } | null = null
  return {
    resolve: async (name) => {
      const r = resolver()
      const [a, aaaa] = await Promise.allSettled([
        r.resolve4(absolute(name)),
        r.resolve6(absolute(name)),
      ])
      return [
        ...(a.status === 'fulfilled' ? a.value : []),
        ...(aaaa.status === 'fulfilled' ? aaaa.value : []),
      ]
    },
    hostAddresses: () => hostPrefixes(networkInterfaces()),
    nat64Prefixes: () => {
      const now = Date.now()
      if (!nat64 || now - nat64.at > NAT64_TRUST_MS) {
        const entry = {
          at: now,
          prefixes: resolver()
            .resolve6('ipv4only.arpa.')
            .then(nat64FromAnswers, () => {
              // A failed discovery is not cached: the next check asks again.
              if (nat64 === entry) nat64 = null
              return [] as string[]
            }),
        }
        nat64 = entry
      }
      return nat64.prefixes
    },
    connect: (address, port) =>
      netConnect({
        host: address,
        port,
        // The address is a literal and Node dials it without a lookup; this makes sure of it.
        lookup: (_h, _o, cb) => cb(new Error('egress: no second lookup'), '', 4),
      }),
    now: () => Date.now(),
    secret: () => randomBytes(32).toString('hex'),
    log,
  }
}
