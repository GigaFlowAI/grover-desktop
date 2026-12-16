import { watch as fsWatch, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'

// the core's change watch. Messages writes new
// texts to `chat.db` through its write-ahead log, so a change to `chat.db` or `chat.db-wal` means
// “something changed”. The watch never opens either file: it only learns that one was touched, so
// what it can say is a count of touches and nothing else. The shell turns each report into the
// content-free `changed` frame; Grover then asks for what changed through the read tools.
//
// At most one report a minute: the first touch after a quiet minute reports at once; touches in
// the next minute are counted and reported together when the minute ends. The count is of
// touches, never of messages. Nothing is logged, and a watch that can't start (the folder is
// missing, or there is no permission yet) is simply no nudges: Grover's 15-minute look covers it.

/** the most often a nudge is sent. */
export const NUDGE_MIN_MS = 60_000

/** The one line the core writes to the shell for a nudge. It has no `seq`: it answers nothing. */
export interface NudgeLine {
  nudge: { count: number }
}

export interface WatchDeps {
  /** `fs.watch` (a spec supplies its own over a temp folder). */
  readonly watch?: typeof fsWatch
  readonly now?: () => number
  readonly setTimer?: (fn: () => void, ms: number) => unknown
  readonly clearTimer?: (t: unknown) => void
  readonly minMs?: number
}

export interface ChatWatch {
  stop(): void
}

// The `-shm` file is left out: SQLite touches it on a read, so Grover's own reads would nudge.
const FILES = new Set(['chat.db', 'chat.db-wal'])

/**
 * Watches the folder of `dbPath` for a touch of the database files and reports `onNudge(count)` at
 * most once per `minMs`. Returns a handle to stop it; never throws.
 */
export function watchChats(
  dbPath: string,
  onNudge: (count: number) => void,
  deps: WatchDeps = {},
): ChatWatch {
  const watch = deps.watch ?? fsWatch
  const now = deps.now ?? Date.now
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout))
  const minMs = deps.minMs ?? NUDGE_MIN_MS
  // The database's own name decides which files count (a spec's fixture is not called `chat.db`).
  const names = new Set([...FILES, basename(dbPath), `${basename(dbPath)}-wal`])
  let pending = 0
  let lastAt: number | null = null
  let timer: unknown = null
  let watcher: FSWatcher | null = null
  let stopped = false

  const flush = () => {
    timer = null
    if (!pending) return
    const count = pending
    pending = 0
    lastAt = now()
    onNudge(count)
  }

  const touched = () => {
    if (stopped) return
    pending += 1
    if (timer !== null) return
    const wait = lastAt === null ? 0 : Math.max(0, lastAt + minMs - now())
    if (wait === 0) flush()
    else timer = setTimer(flush, wait)
  }

  try {
    watcher = watch(dirname(dbPath), { persistent: false }, (_event, name) => {
      if (name && names.has(String(name))) touched()
    })
    watcher.on('error', () => undefined)
  } catch {
    watcher = null
  }
  return {
    stop() {
      stopped = true
      if (timer !== null) clearTimer(timer)
      timer = null
      pending = 0
      watcher?.close()
      watcher = null
    },
  }
}

/** One nudge as the shell reads it: a single line of JSON with the count and nothing else. */
export const encodeNudge = (count: number): string =>
  JSON.stringify({ nudge: { count } } satisfies NudgeLine)
