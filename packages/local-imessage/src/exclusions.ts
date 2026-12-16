import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SUPPORT_DIR } from './support'

// chats Grover never reads. The list lives on this
// Mac in one small file the Messages part's window edits (`ExcludedChats`): `{ "chatIds": [...] }`,
// each id a `chat.guid`. It is read on every call, so a chat added in the menu is honored at once;
// there is no cache. Fail closed: a file that exists but can't be read refuses the call rather than
// reading with no exclusions.

export const DEFAULT_EXCLUDED_PATH = join(SUPPORT_DIR, 'excluded-chats.json')

export class ExclusionsUnreadable extends Error {
  constructor() {
    super('The list of chats Grover never reads could not be read')
    this.name = 'ExclusionsUnreadable'
  }
}

export interface Exclusions {
  /** The chat ids Grover never reads, now. Throws `ExclusionsUnreadable` (fail closed). */
  ids(): ReadonlySet<string>
  /**
   * Grover asks for chats to be kept out (or let back in what it kept out). Absent
   * on a list that can't be edited. Fails closed like `ids`.
   */
  edit?(add: readonly string[], remove: readonly string[]): { added: string[] }
}

export function fileExclusions(path: string = DEFAULT_EXCLUDED_PATH): Exclusions {
  const read = (): Set<string> => {
    let raw: string
    try {
      raw = readFileSync(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set()
      throw new ExclusionsUnreadable()
    }
    try {
      const ids = (JSON.parse(raw) as { chatIds?: unknown } | null)?.chatIds
      if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string'))
        throw new ExclusionsUnreadable()
      return new Set(ids)
    } catch {
      throw new ExclusionsUnreadable()
    }
  }
  return {
    edit(add, remove) {
      const now = read()
      // Which ids were not already kept out: only those are Grover's to lift later (the menu's own
      // exclusion is never Grover's).
      const added = add.filter((id) => !now.has(id))
      for (const id of add) now.add(id)
      for (const id of remove) now.delete(id)
      // Atomic: a reader never sees half a file (the core reads it on every call).
      mkdirSync(dirname(path), { recursive: true })
      const tmp = `${path}.${process.pid}.tmp`
      try {
        writeFileSync(tmp, JSON.stringify({ chatIds: [...now] }))
        renameSync(tmp, path)
      } catch (error) {
        rmSync(tmp, { force: true })
        throw error
      }
      return { added }
    },
    ids: read,
  }
}
