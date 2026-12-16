import { z } from 'zod'
import { browserAddress } from '../../contracts/browser-address'

// the tabs a person left open, kept per chat
// in `browser-tabs.json` in the app's user-data folder, with the account they belong to:
// `{ account: <sha-256 hex>, tabs: { threadId: [{ url, title }] } }` (never a raw id). Only
// non-private tabs are ever handed to `save` (the manager filters them). The
// file holds no partition name: a restored tab always gets its profile fresh from `partitions.ts`
// A missing, unreadable or malformed file is no tabs. No Electron here: the file system
// and the timer are given, so the rules run in a plain Node spec.

export const BROWSER_TABS_FILE = 'browser-tabs.json'
/** a change is on disk within this long (a trailing write; later changes ride the same one). */
export const SAVE_WITHIN_MS = 1500
/** A bound on what a hand-edited or old file can bring back. */
export const MAX_SAVED_CHATS = 100
export const MAX_SAVED_PER_CHAT = 20

export interface SavedTab {
  readonly url: string
  readonly title: string
}
export type SavedTabs = Readonly<Record<string, readonly SavedTab[]>>

/** the tabs' account, as the file keeps it: a SHA-256 in hex. */
export const accountKeySchema = z.string().regex(/^[0-9a-f]{64}$/)

const tabsSchema = z.record(
  z.string().min(1).max(200),
  z.array(z.strictObject({ url: z.string(), title: z.string() })),
)
const fileSchema = z.strictObject({ account: accountKeySchema, tabs: tabsSchema })

/** what a file holds: whose tabs, and the tabs. No account: the file is nobody's. */
export interface SavedFile {
  readonly account: string | null
  readonly tabs: SavedTabs
}

const NOBODY: SavedFile = { account: null, tabs: {} }

/** What a file's text brings back; a bad, old-shaped or keyless file is nobody's, with no tabs. */
export function parseSavedFile(text: string): SavedFile {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return NOBODY
  }
  const parsed = fileSchema.safeParse(json)
  if (!parsed.success) return NOBODY
  return { account: parsed.data.account, tabs: keptTabs(parsed.data.tabs) }
}

/** What a file's tabs bring back: only web addresses, titles cut, within the bounds; else nothing. */
export function parseSavedTabs(text: string): SavedTabs {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return {}
  }
  const parsed = tabsSchema.safeParse(json)
  return parsed.success ? keptTabs(parsed.data) : {}
}

function keptTabs(data: z.infer<typeof tabsSchema>): SavedTabs {
  const out: Record<string, SavedTab[]> = {}
  for (const [threadId, tabs] of Object.entries(data).slice(0, MAX_SAVED_CHATS)) {
    const kept: SavedTab[] = []
    for (const t of tabs) {
      const url = browserAddress(t.url)
      if (url && kept.length < MAX_SAVED_PER_CHAT) kept.push({ url, title: t.title.slice(0, 300) })
    }
    if (kept.length > 0) out[threadId] = kept
  }
  return out
}

/** The file's text: the account key, and the url and title of each tab, nothing else. */
export function serializeSavedFile(account: string, tabs: SavedTabs): string {
  const out: Record<string, SavedTab[]> = {}
  for (const [threadId, list] of Object.entries(tabs))
    if (list.length > 0) out[threadId] = list.map((t) => ({ url: t.url, title: t.title }))
  return JSON.stringify({ account, tabs: out })
}

export interface BrowserStoreFiles {
  /** The file's text, or null when there is none. */
  read(): string | null
  write(text: string): void
  remove(): void
}

export interface BrowserStoreDeps {
  readonly files: BrowserStoreFiles
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (t: unknown) => void
  /** An event code only. */
  readonly log?: (code: string) => void
}

export interface BrowserStore {
  /** What the last run left, and whose (a bad file is nobody's). */
  load(): SavedFile
  /**
   * the account the tabs now belong to, and what they are (null: none, so nothing is
   * written). Bound to one, the file is written for it at once.
   */
  bind(account: string | null, tabs: SavedTabs): void
  /**
   * Asks for the latest tabs to be written within `SAVE_WITHIN_MS`; `latest` is read when it fires.
   * Unbound, nothing is written.
   */
  save(latest: () => SavedTabs): void
  /** Writes now what is pending (the app quits). */
  flush(): void
  /** unbinds, forgets any pending write and deletes the file; false when the delete failed. */
  clear(): boolean
}

export function createBrowserStore(d: BrowserStoreDeps): BrowserStore {
  const setTimer = d.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = d.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const log = (code: string): void => {
    try {
      d.log?.(code)
    } catch {
      // a failing logger never changes the answer
    }
  }
  let timer: unknown = null
  let pending: (() => SavedTabs) | null = null
  let account: string | null = null

  const write = (): void => {
    const latest = pending
    pending = null
    timer = null
    if (!latest || account === null) return
    try {
      d.files.write(serializeSavedFile(account, latest()))
    } catch {
      log('browser_store_write_failed')
    }
  }
  const save = (latest: () => SavedTabs): void => {
    if (account === null) return
    pending = latest
    if (timer === null) timer = setTimer(write, SAVE_WITHIN_MS)
  }

  return {
    load() {
      try {
        const text = d.files.read()
        return text === null ? NOBODY : parseSavedFile(text)
      } catch {
        log('browser_store_read_failed')
        return NOBODY
      }
    },
    bind(next, tabs) {
      if (timer !== null) clearTimer(timer)
      timer = null
      account = next
      pending = () => tabs
      write()
    },
    save,
    flush() {
      if (timer !== null) clearTimer(timer)
      write()
    },
    clear() {
      if (timer !== null) clearTimer(timer)
      timer = null
      pending = null
      account = null
      try {
        d.files.remove()
        return true
      } catch {
        log('browser_store_clear_failed')
        return false
      }
    },
  }
}
