import type { TabId } from '../../../contracts/bridge'

// with the native view shown over the canvas, the
// person's clicks, keys and scrolls go to the page directly, not through the cloud. So the cloud's
// 5-second driver rule still holds, the web is told that input happened: the tab's id and
// nothing else (no position, key or text), only for the tab shown now, at most once a second each.

/** The most often one tab's input is reported. */
export const INPUT_REPORT_MS = 1_000

export { isPersonInput } from '../../tabs/person-input'

export interface ActivityDeps {
  /** The tab shown over the canvas now, or null. */
  shown(): TabId | null
  /** Hears each report: the id only. */
  report(id: TabId): void
  readonly now?: () => number
}

export interface Activity {
  /** The person's input reached this tab. */
  input(id: TabId): void
}

export function createActivity(d: ActivityDeps): Activity {
  const now = d.now ?? Date.now
  const last = new Map<TabId, number>()
  return {
    input(id) {
      if (d.shown() !== id) return
      const t = now()
      const before = last.get(id)
      if (before !== undefined && t - before < INPUT_REPORT_MS) return
      last.set(id, t)
      if (last.size > 64) last.delete(last.keys().next().value as TabId) // bounded: old tabs go
      d.report(id)
    },
  }
}
