import type { Rect } from '../contracts/bridge'
import { accountKeyOf, createAccountTabs } from '../main/browser/account-tabs'
import {
  createBrowserStore,
  serializeSavedFile,
  type BrowserStoreFiles,
  type SavedTabs,
} from '../main/browser/browser-store'
import {
  createPersonTabs,
  type AccountTabs,
  type PersonPlacement,
  type PersonTabs,
  type PersonView,
  type PersonViewHooks,
  type PersonViewState,
  type PersonViews,
} from '../main/browser/person-tabs'

// person-tab views in memory, for the person-tab
// specs and the fake bridge host. Each records what it loaded, where it was placed and whether it
// was destroyed; a test drives what a page would do (title, navigation, a pop-up, a crash).

export interface FakePersonView extends PersonView {
  readonly id: string
  readonly partition: string
  readonly loads: string[]
  /** What the page shows now; a test sets it, then calls `changed()`. */
  page: PersonViewState
  /** The rect it is drawn at, or null when it is out of the window. */
  placed: Rect | null
  destroyed: boolean
  readonly calls: string[]
  changed(): void
  popup(url: string): void
  /** the page's session saved a download (the file name only). */
  download(name: string): void
  crash(): void
}

export interface FakePersonViews extends PersonViews {
  readonly made: FakePersonView[]
  /** Partitions emptied (each wipe asked for), in order. */
  readonly wiped: string[]
  /** The next `create` throws, as a failed view does. */
  failNext: boolean
  /** this many next wipes reject, as a profile that could not be emptied. */
  failWipes: number
  /** while set, every wipe waits for it (a test resolves it), as a slow disk does. */
  holdWipes: Promise<void> | null
}

export function fakePersonViews(): FakePersonViews {
  const made: FakePersonView[] = []
  const wiped: string[] = []
  const views: FakePersonViews = {
    made,
    wiped,
    failNext: false,
    failWipes: 0,
    holdWipes: null,
    create({ id, partition, hooks }: { id: string; partition: string; hooks: PersonViewHooks }) {
      if (views.failNext) {
        views.failNext = false
        throw new Error('view failed')
      }
      const v: FakePersonView = {
        id,
        partition,
        loads: [],
        calls: [],
        page: { url: '', title: '', loading: false, canGoBack: false, canGoForward: false },
        placed: null,
        destroyed: false,
        state: () => v.page,
        load(url) {
          v.loads.push(url)
          v.page = { ...v.page, url }
        },
        back: () => void v.calls.push('back'),
        forward: () => void v.calls.push('forward'),
        reload: () => void v.calls.push('reload'),
        stop: () => void v.calls.push('stop'),
        place(rect) {
          v.placed = rect
        },
        unplace() {
          v.placed = null
        },
        destroy() {
          v.destroyed = true
          v.placed = null
        },
        changed: () => hooks.changed(),
        popup: (url) => hooks.popup(url),
        download: (name) => hooks.downloaded(name),
        crash: () => hooks.crashed(),
      }
      made.push(v)
      return v
    },
    async wipe(partition) {
      wiped.push(partition)
      if (views.holdWipes) await views.holdWipes
      if (views.failWipes > 0) {
        views.failWipes--
        throw new Error('wipe failed')
      }
    },
  }
  return views
}

/** Person tabs over in-memory views, at zoom 1 in a 1280×800 viewport (the manager, ungated). */
export function fakePersonTabs(views: PersonViews = fakePersonViews()): PersonTabs {
  const placement: PersonPlacement = {
    viewport: () => ({ width: 1280, height: 800 }),
    zoom: () => 1,
    offset: () => ({ x: 0, y: 0 }),
  }
  let n = 0
  return createPersonTabs({
    views,
    placement,
    uuid: () => `0a1b2c3d-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  })
}

/** `browser-tabs.json` in memory, and a timer a test advances by hand. */
export interface FakeBrowserFiles extends BrowserStoreFiles {
  /** The file's text, or null when there is none. */
  text: string | null
  /** Times written, deleted. */
  writes: number
  removes: number
  /** Runs the timers due after `ms` more milliseconds. */
  advance(ms: number): void
  readonly setTimer: (fn: () => void, ms: number) => unknown
  readonly clearTimer: (t: unknown) => void
}

export function fakeBrowserFiles(text: string | null = null): FakeBrowserFiles {
  let now = 0
  let next = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  const f: FakeBrowserFiles = {
    text,
    writes: 0,
    removes: 0,
    read: () => f.text,
    write(t) {
      f.text = t
      f.writes++
    },
    remove() {
      f.text = null
      f.removes++
    },
    setTimer(fn, ms) {
      const id = ++next
      timers.set(id, { at: now + ms, fn })
      return id
    },
    clearTimer: (t) => void timers.delete(t as number),
    advance(ms) {
      now += ms
      for (const [id, t] of [...timers]) {
        if (t.at > now) continue
        timers.delete(id)
        t.fn()
      }
    },
  }
  return f
}

/** made-up accounts, as `session.account` names them. */
export const DANA = 'p_dana'
export const LEE = 'p_lee'

/** A saved file for `account` (its key, never the id) with these tabs. */
export const savedFileFor = (account: string, tabs: SavedTabs): string =>
  serializeSavedFile(accountKeyOf(account), tabs)

/**
 * Person tabs as the app holds them (answered for the page's account only) over in-memory
 * views and a saved-tabs store over `files`. Nothing is listed until `account` is called.
 */
export function fakeAccountTabs(
  views: PersonViews,
  files: FakeBrowserFiles,
  log?: (code: string) => void,
): AccountTabs {
  let n = 0
  const store = createBrowserStore({
    files,
    setTimer: files.setTimer,
    clearTimer: files.clearTimer,
  })
  return createAccountTabs({
    tabs: createPersonTabs({
      views,
      placement: {
        viewport: () => ({ width: 1280, height: 800 }),
        zoom: () => 1,
        offset: () => ({ x: 0, y: 0 }),
      },
      uuid: () => `0a1b2c3d-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      store,
    }),
    store,
    ...(log ? { log } : {}),
  })
}

/** `fakeAccountTabs`, already signed in as `account` (Dana unless named). */
export async function fakePersonTabsWithStore(
  views: PersonViews,
  files: FakeBrowserFiles,
  account: string = DANA,
): Promise<AccountTabs> {
  const tabs = fakeAccountTabs(views, files)
  await tabs.account({ known: true, account })
  return tabs
}
