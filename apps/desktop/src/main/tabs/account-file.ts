import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// the one small file
// that says whose sign-ins `persist:grover-tabs-me` holds. It holds a SHA-256 key, never the account
// id. No file means nobody is known to own the profile, so the next known account wipes it first.

export const WORK_ACCOUNT_FILE = 'work-tabs-account.json'

/** What the file says: the key of the account whose sign-ins the profile holds, or null (empty). */
export interface WorkAccountFile {
  /** The saved owner (a key, or null for an emptied profile); undefined: no file, or unreadable. */
  read(): string | null | undefined
  write(account: string | null): void
  /** Forgets the owner: the profile is about to be emptied, so a crash mid-wipe wipes again. */
  remove(): void
}

/** `work-tabs-account.json` in the user-data folder, written whole then renamed (0600). */
export function userDataAccountFile(dir: string): WorkAccountFile {
  const file = join(dir, WORK_ACCOUNT_FILE)
  const tmp = `${file}.tmp`
  return {
    read() {
      try {
        const v = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown; account?: unknown }
        if (v.version !== 1) return undefined
        if (v.account === null) return null
        return typeof v.account === 'string' && /^[0-9a-f]{64}$/.test(v.account)
          ? v.account
          : undefined
      } catch {
        return undefined
      }
    },
    write(account) {
      mkdirSync(dir, { recursive: true })
      try {
        writeFileSync(tmp, JSON.stringify({ version: 1, account }), { mode: 0o600 })
        chmodSync(tmp, 0o600)
        renameSync(tmp, file)
      } catch (e) {
        rmSync(tmp, { force: true })
        throw e
      }
    },
    remove() {
      rmSync(tmp, { force: true })
      rmSync(file, { force: true })
    },
  }
}
