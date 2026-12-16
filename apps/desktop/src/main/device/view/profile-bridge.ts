import { siteSchema, type ProfileSite } from '../../../contracts/bridge'
import { HOST_PARTITION } from '../../tabs/partitions'

// what the person sees and clears of the sign-ins this
// computer keeps for Grover's view and the work tabs: the `me` partition, `persist:grover-tabs-me`,
// and no other. The answer is host names only: a cookie's name and value never leave
// this file's jar. The app's own partition (its sign-in) is never read or cleared.
// The Electron jar is `electron-cookies.ts`; specs use `memoryProfileJar`.

/** The partition's cookies, seen by their domain only. */
export interface ProfileJar {
  /** Each cookie's domain as stored (`.github.com`, `mail.example.com`); repeats allowed. */
  domains(partition: string): Promise<string[]>
  /** Removes the cookies whose domain is one of these, and those hosts' sites' storage. */
  remove(partition: string, domains: readonly string[]): Promise<void>
  /** Removes every cookie and all storage of the partition. */
  clearAll(partition: string): Promise<void>
}

export interface ProfileBridge {
  list(): Promise<ProfileSite[]>
  clear(site?: string): Promise<void>
}

/** Two-part public suffixes (a short list, the same as the cloud's `siteOf`). */
const TWO_PART = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'co.nz',
  'co.jp',
  'com.br',
])

/** The registrable host a cookie domain sits under (`.mail.github.com` → `github.com`). */
export function siteOfDomain(domain: string): string | null {
  const host = domain.trim().toLowerCase().replace(/^\.+/, '').replace(/\.$/, '')
  if (!host || host.includes(':') || host.includes('/')) return null
  if (/^[\d.]+$/.test(host) || !host.includes('.')) return host // an address or `localhost`
  const parts = host.split('.')
  const take = TWO_PART.has(parts.slice(-2).join('.')) ? 3 : 2
  return parts.slice(-take).join('.')
}

export function createProfileBridge(jar: ProfileJar): ProfileBridge {
  const partition = HOST_PARTITION // the `me` profile, never the app's
  return {
    async list() {
      const sites = new Set<string>()
      for (const d of await jar.domains(partition)) {
        const site = siteOfDomain(d)
        if (site && siteSchema.safeParse(site).success) sites.add(site)
      }
      return [...sites].sort().map((site) => ({ site }))
    },
    async clear(site) {
      if (site === undefined) return jar.clearAll(partition)
      const want = site.toLowerCase()
      const domains = [...new Set(await jar.domains(partition))].filter(
        (d) => siteOfDomain(d) === want,
      )
      if (domains.length > 0) await jar.remove(partition, domains)
    },
  }
}

interface Kept {
  readonly domain: string
  readonly name: string
  readonly value: string
}

/** An in-memory jar, for specs: cookies and a set of storage hosts per partition. */
export function memoryProfileJar(): ProfileJar & {
  readonly cookies: Map<string, Kept[]>
  readonly storage: Map<string, Set<string>>
  put(partition: string, domain: string, name: string, value: string): void
} {
  const cookies = new Map<string, Kept[]>()
  const storage = new Map<string, Set<string>>()
  const hostOf = (d: string): string => d.replace(/^\.+/, '')
  return {
    cookies,
    storage,
    put(partition, domain, name, value) {
      cookies.set(partition, [...(cookies.get(partition) ?? []), { domain, name, value }])
      storage.set(partition, (storage.get(partition) ?? new Set()).add(hostOf(domain)))
    },
    domains: (p) => Promise.resolve((cookies.get(p) ?? []).map((c) => c.domain)),
    remove(p, domains) {
      cookies.set(
        p,
        (cookies.get(p) ?? []).filter((c) => !domains.includes(c.domain)),
      )
      for (const d of domains) storage.get(p)?.delete(hostOf(d))
      return Promise.resolve()
    },
    clearAll(p) {
      cookies.delete(p)
      storage.delete(p)
      return Promise.resolve()
    },
  }
}
