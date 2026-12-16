import type { ViewCookies } from './cookies'
import type { ProfileJar } from './profile-bridge'

// `ViewCookies` over Electron's `session.cookies` of a
// partition. Electron is required inside each call, so a Jest spec that imports this file never
// loads it.

const electronSession = (partition: string): Electron.Session => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- see the note above
  const { session } = require('electron') as typeof import('electron')
  return session.fromPartition(partition)
}

export const electronCookies: ViewCookies = {
  async get(partition, site) {
    const list = await electronSession(partition).cookies.get({ domain: site })
    return Object.fromEntries(list.map((c) => [c.name, c.value]))
  },
  async set(partition, site, cookies) {
    const jar = electronSession(partition).cookies
    for (const [name, value] of Object.entries(cookies))
      await jar.set({ url: `https://${site}/`, name, value, secure: true })
  },
  async clear(partition) {
    await electronSession(partition).clearStorageData()
  },
}

/** Every storage but cookies, which are removed one by one (by domain) above. */
const STORAGES = [
  'filesystem',
  'indexdb',
  'localstorage',
  'shadercache',
  'serviceworkers',
  'cachestorage',
] as const

/**
 * the `me` partition's cookies by domain. Values are read by Electron's
 * cookie store and dropped here: only the domain is handed on.
 */
export const electronProfileJar: ProfileJar = {
  async domains(partition) {
    const list = await electronSession(partition).cookies.get({})
    return list.map((c) => c.domain ?? '').filter((d) => d !== '')
  },
  async remove(partition, domains) {
    const ses = electronSession(partition)
    const want = new Set(domains)
    for (const c of await ses.cookies.get({})) {
      if (!c.domain || !want.has(c.domain)) continue
      const host = c.domain.replace(/^\.+/, '')
      await ses.cookies.remove(`http${c.secure ? 's' : ''}://${host}${c.path ?? '/'}`, c.name)
    }
    const hosts = new Set(domains.map((d) => d.replace(/^\.+/, '')))
    for (const host of hosts)
      for (const origin of [`https://${host}`, `http://${host}`])
        await ses.clearStorageData({ origin, storages: [...STORAGES] })
  },
  async clearAll(partition) {
    const ses = electronSession(partition)
    await ses.clearStorageData()
    await ses.clearCache()
    await ses.clearAuthCache()
  },
}
