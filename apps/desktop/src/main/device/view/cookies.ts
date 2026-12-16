// a view session's cookies, read and set through the
// partition's own cookie store (Electron's `session.cookies`, never CDP). Only an
// `ephemeral` session uses it: the `me` profile's cookies never leave this computer. The Electron
// side is `electron-cookies.ts`; specs use `memoryCookies`.

export interface ViewCookies {
  /** The site's cookies (name to value) in that partition. */
  get(partition: string, site: string): Promise<Record<string, string>>
  /** Sets each cookie for the site (https only) in that partition. */
  set(partition: string, site: string, cookies: Readonly<Record<string, string>>): Promise<void>
  /** wipes an in-memory partition when its session closes. */
  clear(partition: string): Promise<void>
}

/** An in-memory store, for specs. */
export function memoryCookies(): ViewCookies & {
  readonly jars: Map<string, Map<string, Record<string, string>>>
} {
  const jars = new Map<string, Map<string, Record<string, string>>>()
  const jar = (p: string): Map<string, Record<string, string>> => {
    let j = jars.get(p)
    if (!j) jars.set(p, (j = new Map<string, Record<string, string>>()))
    return j
  }
  return {
    jars,
    get: (p, site) => Promise.resolve({ ...(jar(p).get(site) ?? {}) }),
    set(p, site, cookies) {
      jar(p).set(site, { ...(jar(p).get(site) ?? {}), ...cookies })
      return Promise.resolve()
    },
    clear(p) {
      jars.delete(p)
      return Promise.resolve()
    },
  }
}
