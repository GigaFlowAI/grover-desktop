import { randomUUID } from 'node:crypto'
import {
  rectIsVisible,
  type BrowserChanged,
  type BrowserTab,
  type BrowserTabId,
} from '../../contracts/bridge'
import { browserAddress } from '../../contracts/browser-address'
import { scaleRect } from '../shell/placement.rules'
import { assertBrowserPartition, browserPartitionFor } from '../tabs/partitions'
import { closeViews, restoreEntries, snapshotOf, wipeEverything } from './person-entries'
import type { PersonFailure, PersonTabsCore, PersonTabsDeps, PersonViewHooks } from './person-view'
import { personTabOf, type Entry } from './person-entry'
import { pendingWipes } from './pending-wipes'

export type {
  AccountTabs,
  PersonAnswer,
  PersonFailure,
  PersonPlacement,
  PersonTabs,
  PersonTabsCore,
  PersonTabsDeps,
  PersonView,
  PersonViewHooks,
  PersonViewState,
  PersonViews,
} from './person-view'

// the
// tabs a person opens in a group chat's strip. Their own manager, outside `TabManager` and
// `TabsPort`: no CDP, no idle sweep, no `TabEvent`, so the device channel and the cloud
// can neither list, read nor drive one. Its own cap (`MAX_PERSON_TABS`, apart from the work tabs'
// `MAX_LIVE_TABS`). Only the main view hears about them, over the local bridge. No Electron here:
// `browser-electron.ts` builds the real views; this runs in a plain Node spec against fakes.
// A log line carries a code, never a URL or a title.

/** live browser views across all chats; sleeping entries don't count. */
export const MAX_PERSON_TABS = 8
/** entries (live and sleeping) in one chat. */
export const MAX_PERSON_ENTRIES_PER_CHAT = 20
/** A refused pop-up is logged at most this often, so a flooding page cannot flood the log. */
export const POPUP_LOG_EVERY_MS = 10_000

const failure = (code: PersonFailure['code']): PersonFailure => ({ code })

export function createPersonTabs(d: PersonTabsDeps): PersonTabsCore {
  const uuid = d.uuid ?? randomUUID
  const log = (code: string): void => {
    try {
      d.log?.(code)
    } catch {
      // a failing logger never changes the answer
    }
  }
  const entries = new Map<BrowserTabId, Entry>()
  const listeners = new Set<(e: BrowserChanged) => void>()
  let clock = 0
  const now = d.now ?? Date.now
  let lastDropLog = -Infinity
  const wipes = pendingWipes()

  const list = (threadId: string): BrowserTab[] =>
    [...entries.values()].filter((e) => e.threadId === threadId).map(personTabOf)
  const notify = (threadId: string): void => {
    const event: BrowserChanged = { threadId, tabs: list(threadId) }
    for (const l of [...listeners]) {
      try {
        l(event)
      } catch {
        log('browser_listener_failed')
      }
    }
  }
  const emit = (threadId: string): void => {
    d.store?.save(() => snapshotOf(entries.values(), personTabOf))
    notify(threadId)
  }

  const live = (): Entry[] => [...entries.values()].filter((e) => e.view !== null)

  /** Keeps what the page said, so a sleeping tab still has its address and title. */
  const remember = (e: Entry): void => {
    const s = e.view?.state()
    if (!s) return
    if (s.url) e.url = s.url
    if (s.title) e.title = s.title
  }

  const sleep = (e: Entry): void => {
    remember(e)
    e.view?.unplace()
    e.view?.destroy()
    e.view = null
    e.shown = false
  }

  /** room for one more live view, by sleeping the least recently shown hidden non-private tab. */
  const makeRoom = (except?: BrowserTabId, mayEvict = true): boolean => {
    if (live().length < MAX_PERSON_TABS) return true
    if (!mayEvict) return false
    const victim = live()
      .filter((e) => !e.private && !e.shown && e.id !== except)
      .sort((a, b) => a.stamp - b.stamp)[0]
    if (!victim) return false
    sleep(victim)
    log('browser_sleep')
    emit(victim.threadId)
    return true
  }

  const hooksFor = (id: BrowserTabId): PersonViewHooks => ({
    changed() {
      const e = entries.get(id)
      if (!e?.view) return
      remember(e)
      emit(e.threadId)
    },
    popup(url) {
      const e = entries.get(id)
      if (!e) return
      // a new tab in the same chat and profile, counted toward the caps; else dropped. A
      // pop-up only takes a free slot: it never sleeps another tab, and its
      // opener is never the one given up.
      const r = openEntry(e.threadId, url, e.private, e.partition, { opener: id, mayEvict: false })
      if (r.code !== undefined) {
        const t = now()
        if (t - lastDropLog >= POPUP_LOG_EVERY_MS) {
          lastDropLog = t
          log('browser_popup_dropped')
        }
      }
    },
    crashed() {
      const e = entries.get(id)
      if (!e?.view) return
      // the page is gone; the tab stays as a sleeping one and Reload wakes it.
      log('browser_renderer_gone')
      sleep(e)
      e.crashed = true
      emit(e.threadId)
    },
  })

  const startView = (e: Entry): void => {
    const view = d.views.create({ id: e.id, partition: e.partition, hooks: hooksFor(e.id) })
    e.view = view
    e.crashed = false
    if (e.url) wipes.loadWhenClear(e, e.url)
  }

  /** Makes one entry; `partition` is given for a pop-up, which shares its opener's profile. */
  const openEntry = (
    threadId: string,
    raw: string,
    isPrivate: boolean,
    partition?: string,
    popup?: { opener: BrowserTabId; mayEvict: boolean },
  ): { id: BrowserTabId; code?: undefined } | { code: PersonFailure['code']; id?: undefined } => {
    const url = browserAddress(raw)
    if (!url) return { code: 'invalid' }
    if (
      [...entries.values()].filter((e) => e.threadId === threadId).length >=
      MAX_PERSON_ENTRIES_PER_CHAT
    )
      return { code: 'busy' }
    if (!makeRoom(popup?.opener, popup?.mayEvict ?? true)) return { code: 'busy' }
    const id: BrowserTabId = `btab-${uuid()}`
    const part = partition ?? browserPartitionFor(isPrivate, uuid())
    assertBrowserPartition(part) // only ever a browser profile
    const e: Entry = {
      id,
      threadId,
      private: isPrivate,
      partition: part,
      url,
      title: '',
      view: null,
      crashed: false,
      shown: false,
      stamp: ++clock,
    }
    // the entry exists only if its view was made; a throw leaves nothing behind.
    try {
      startView(e)
    } catch {
      log('browser_view_failed')
      wipeIfUnused(part, isPrivate)
      return { code: 'busy' }
    }
    entries.set(id, e)
    emit(threadId)
    return { id }
  }

  const wake = (e: Entry): boolean => {
    if (e.view) return true
    if (!makeRoom(e.id)) return false
    try {
      startView(e)
    } catch {
      log('browser_view_failed')
      e.view = null
      return false
    }
    return true
  }

  const need = (id: BrowserTabId): Entry | null => entries.get(id) ?? null

  const unshowOthers = (id: BrowserTabId): void => {
    for (const o of entries.values()) {
      if (o.id === id || !o.shown) continue
      o.view?.unplace()
      o.shown = false
      o.stamp = ++clock
      emit(o.threadId)
    }
  }

  const hideEntry = (e: Entry): void => {
    if (!e.shown) return
    e.view?.unplace()
    e.shown = false
    e.stamp = ++clock
    emit(e.threadId)
  }

  const wipeIfUnused = (partition: string, wasPrivate: boolean): void => {
    if (!wasPrivate) return
    if ([...entries.values()].some((e) => e.partition === partition)) return
    void wipes.run(partition, () => d.views.wipe(partition))
  }

  return {
    list,
    open(o) {
      const r = openEntry(o.threadId, o.url, o.private === true)
      if (r.code !== undefined) {
        log(r.code === 'invalid' ? 'browser_open_refused' : 'browser_open_busy')
        return failure(r.code)
      }
      return { id: r.id }
    },
    navigate(id, url) {
      const e = need(id)
      if (!e) return failure('not_found')
      const address = browserAddress(url)
      if (!address) {
        log('browser_navigate_refused')
        return failure('invalid')
      }
      e.url = address
      if (e.view) wipes.loadWhenClear(e, address)
      else if (e.crashed) {
        // the new address waits for Reload
      } else if (!wake(e)) return failure('busy')
      emit(e.threadId)
      return null
    },
    back(id) {
      const e = need(id)
      if (!e) return failure('not_found')
      e.view?.back()
      return null
    },
    forward(id) {
      const e = need(id)
      if (!e) return failure('not_found')
      e.view?.forward()
      return null
    },
    reload(id) {
      const e = need(id)
      if (!e) return failure('not_found')
      if (e.view) e.view.reload()
      else {
        // a sleeping or crashed tab: Reload brings it back, and clears a crash
        if (!wake(e)) return failure('busy')
        emit(e.threadId)
      }
      return null
    },
    stop(id) {
      const e = need(id)
      if (!e) return failure('not_found')
      e.view?.stop()
      return null
    },
    show(id, rect) {
      const e = need(id)
      if (!e) return failure('not_found')
      // no area, or wholly outside the viewport, hides.
      if (!rectIsVisible(rect, d.placement.viewport())) {
        hideEntry(e)
        return null
      }
      if (e.crashed) return null // a crashed tab stays down until Reload
      if (!wake(e)) return failure('busy')
      unshowOthers(id)
      e.view?.place(scaleRect(rect, d.placement.zoom(), d.placement.offset()))
      const was = e.shown
      e.shown = true
      e.stamp = ++clock
      if (!was) emit(e.threadId)
      return null
    },
    hide(id) {
      const e = need(id)
      if (!e) return failure('not_found')
      hideEntry(e)
      return null
    },
    close(id) {
      const e = need(id)
      if (!e) return failure('not_found')
      e.view?.unplace()
      e.view?.destroy()
      entries.delete(id)
      wipeIfUnused(e.partition, e.private)
      emit(e.threadId)
      return null
    },
    hideAll() {
      for (const e of entries.values()) hideEntry(e)
    },
    onChange(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    restore(saved) {
      // asleep, after whatever is open (the gate restores only into an empty manager).
      for (const e of restoreEntries(saved, uuid)) entries.set(e.id, { ...e, stamp: ++clock })
    },
    wipeAll: () => wipeEverything(entries, d.views, d.store, notify, wipes), // writes no file
    dispose() {
      d.store?.flush()
      closeViews(entries, d.views)
      listeners.clear()
    },
  }
}
