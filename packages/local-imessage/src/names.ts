import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

// contact names are resolved on this Mac, from the person's
// own address book, only when the Contacts permission is granted; no address book leaves the Mac,
// and without the permission a handle is shown as it is. The names are held in this process's memory
// for a few minutes (never written anywhere) so each call does not re-read the address book.

export interface NameResolver {
  /** The contact's name for a phone number or email handle, or null. */
  name(handle: string): string | null
}

export const noNames: NameResolver = { name: () => null }

const digits = (s: string) => s.replace(/\D/g, '')
/** Phones match on their last ten digits (a +1 prefix or none), emails case-insensitively. */
export const handleKey = (handle: string): string =>
  handle.includes('@') ? handle.trim().toLowerCase() : digits(handle).slice(-10)

export function fixedNames(table: Record<string, string>): NameResolver {
  const map = new Map(Object.entries(table).map(([h, n]) => [handleKey(h), n]))
  return { name: (h) => map.get(handleKey(h)) ?? null }
}

type Row = Record<string, unknown>
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

function displayName(r: Row): string | null {
  const person = [str(r['ZFIRSTNAME']), str(r['ZLASTNAME'])].filter(Boolean).join(' ')
  return person || str(r['ZNICKNAME']) || str(r['ZORGANIZATION']) || null
}

/** The address book databases of the signed-in person: the root one and each source's. */
export function addressBookPaths(
  home: string = homedir(),
  exists: (p: string) => boolean = existsSync,
): string[] {
  const root = join(home, 'Library', 'Application Support', 'AddressBook')
  const out = [join(root, 'AddressBook-v22.abcddb')].filter(exists)
  const sources = join(root, 'Sources')
  if (exists(sources))
    for (const d of readdirSync(sources)) {
      const p = join(sources, d, 'AddressBook-v22.abcddb')
      if (exists(p)) out.push(p)
    }
  return out
}

/** Reads each address book read-only, once per `ttlMs`. A book that can't be opened is skipped. */
export function contactNames(
  paths: () => string[] = () => addressBookPaths(),
  ttlMs = 5 * 60_000,
  now: () => number = Date.now,
): NameResolver {
  let loaded = -Infinity
  let map = new Map<string, string>()
  const load = () => {
    const next = new Map<string, string>()
    for (const path of paths()) {
      let db: DatabaseSync | undefined
      try {
        db = new DatabaseSync(path, { readOnly: true })
        const owners = new Map<number, string>()
        for (const r of db.prepare('SELECT * FROM ZABCDRECORD').all() as Row[]) {
          const name = displayName(r)
          if (name && typeof r['Z_PK'] === 'number') owners.set(r['Z_PK'], name)
        }
        const link = (sql: string, col: string) => {
          for (const r of db!.prepare(sql).all() as Row[]) {
            const owner = r['ZOWNER']
            const name = typeof owner === 'number' ? owners.get(owner) : undefined
            const key = handleKey(str(r[col]))
            if (name && key) next.set(key, name)
          }
        }
        link('SELECT ZOWNER, ZFULLNUMBER FROM ZABCDPHONENUMBER', 'ZFULLNUMBER')
        link('SELECT ZOWNER, ZADDRESS FROM ZABCDEMAILADDRESS', 'ZADDRESS')
      } catch {
        // Not readable (permission, an unfamiliar schema): those names stay handles.
      } finally {
        db?.close()
      }
    }
    map = next
    loaded = now()
  }
  return {
    name(handle) {
      if (now() - loaded > ttlMs) load()
      return map.get(handleKey(handle)) ?? null
    },
  }
}
