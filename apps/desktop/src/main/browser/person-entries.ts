import type { BrowserTab, BrowserTabId } from '../../contracts/bridge'
import { browserAddress } from '../../contracts/browser-address'
import { assertBrowserPartition, BROWSER_PARTITION, browserPartitionFor } from '../tabs/partitions'
import type { BrowserStore, SavedTabs } from './browser-store'
import type { PendingWipes } from './pending-wipes'
import type { Entry } from './person-entry'
import type { PersonViews } from './person-view'

// the person-tab manager's entries and the three
// things done with them as a whole: save them, bring them back, close them all. Pure over
// the entries and the views it is handed; `person-tabs.ts` owns the map.

/** the non-private tabs per chat, in the order they were opened; never a partition name. */
export function snapshotOf(entries: Iterable<Entry>, tabOf: (e: Entry) => BrowserTab): SavedTabs {
  const out: Record<string, { url: string; title: string }[]> = {}
  for (const e of entries) {
    if (e.private) continue
    const t = tabOf(e)
    if (t.url === '') continue
    ;(out[e.threadId] ??= []).push({ url: t.url, title: t.title })
  }
  return out
}

/**
 * what the last run left comes back asleep: no view, so no page loads until one is shown.
 * The profile is picked here, fresh, never read from the file: always the person's own.
 */
export function restoreEntries(saved: SavedTabs, uuid: () => string): Omit<Entry, 'stamp'>[] {
  const out: Omit<Entry, 'stamp'>[] = []
  for (const [threadId, tabs] of Object.entries(saved)) {
    for (const t of tabs) {
      const url = browserAddress(t.url)
      if (!url) continue
      const partition = browserPartitionFor(false)
      assertBrowserPartition(partition)
      const id: BrowserTabId = `btab-${uuid()}`
      out.push({
        id,
        threadId,
        private: false,
        partition,
        url,
        title: t.title,
        view: null,
        crashed: false,
        shown: false,
      })
    }
  }
  return out
}

/** Closes every view; the entries are gone. Each view on its own: one that throws stops none. */
function closeAll(entries: Map<BrowserTabId, Entry>): {
  threads: Set<string>
  privates: Set<string>
  ok: boolean
} {
  const threads = new Set<string>()
  const privates = new Set<string>()
  let ok = true
  for (const e of entries.values()) {
    threads.add(e.threadId)
    if (e.private) privates.add(e.partition)
    try {
      e.view?.unplace()
      e.view?.destroy()
    } catch {
      ok = false
    }
  }
  entries.clear()
  return { threads, privates, ok }
}

/** Closes every view and empties every Private partition (the app quits); the entries are gone. */
export function closeViews(entries: Map<BrowserTabId, Entry>, views: PersonViews): Set<string> {
  const { threads, privates } = closeAll(entries)
  for (const p of privates) void views.wipe(p).catch(() => undefined)
  return threads
}

/**
 * an account boundary on this computer: the saved file deleted first, every view closed,
 * the person's browser profile and every Private partition emptied (their sign-ins go with the
 * account), then each chat told its tabs are gone. Each step runs whatever the one before did, so
 * a throw never leaves the file or the profile behind; true only when every step succeeded (the
 * caller tries again otherwise). `wipes` holds each wipe while it runs, for an open to wait on.
 */
export async function wipeEverything(
  entries: Map<BrowserTabId, Entry>,
  views: PersonViews,
  store: BrowserStore | undefined,
  notify: (threadId: string) => void,
  wipes: PendingWipes,
): Promise<boolean> {
  let ok = true
  try {
    if (store && !store.clear()) ok = false
  } catch {
    ok = false
  }
  const closed = closeAll(entries)
  if (!closed.ok) ok = false
  const done = [BROWSER_PARTITION, ...closed.privates].map((p) => wipes.run(p, () => views.wipe(p)))
  if (!(await Promise.all(done)).every(Boolean)) ok = false
  for (const t of closed.threads) {
    try {
      notify(t)
    } catch {
      ok = false
    }
  }
  return ok
}
