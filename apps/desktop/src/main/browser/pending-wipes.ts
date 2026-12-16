import type { Entry } from './person-entry'

// each partition's wipe while it runs, so
// a page in that partition loads only once its storage is empty (an open or a wake right after a
// boundary never races the wipe).

export interface PendingWipes {
  /** Holds `wipe` as the partition's pending wipe until it settles; answers it. */
  track(partition: string, wipe: Promise<boolean>): Promise<boolean>
  /** Runs `wipe` for `partition` as its pending wipe; true when it emptied, never rejects. */
  run(partition: string, wipe: () => Promise<void>): Promise<boolean>
  /** Loads `url` in the entry's view, after any pending wipe of its partition. */
  loadWhenClear(e: Entry, url: string): void
}

export function pendingWipes(): PendingWipes {
  const wiping = new Map<string, Promise<boolean>>()
  const track = (partition: string, wipe: Promise<boolean>): Promise<boolean> => {
    const done = wipe.finally(() => {
      if (wiping.get(partition) === done) wiping.delete(partition)
    })
    wiping.set(partition, done)
    return done
  }
  return {
    track,
    run(partition, wipe) {
      // started now (not a tick later), so the wipe is under way before anything else runs
      let started: Promise<void>
      try {
        started = wipe()
      } catch (e) {
        started = Promise.reject(e instanceof Error ? e : new Error(String(e)))
      }
      return track(
        partition,
        started.then(
          () => true,
          () => false,
        ),
      )
    },
    loadWhenClear(e, url) {
      const view = e.view
      if (!view) return
      const pending = wiping.get(e.partition)
      if (!pending) return view.load(url)
      void pending.then(() => {
        if (e.view === view) view.load(url)
      })
    },
  }
}
