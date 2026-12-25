import type { PageAccount } from '../shell/page-account'
import type { BrowserStore, SavedTabs } from './browser-store'
import type {
  BrowserChanged,
  BrowserOpen,
  BrowserTab,
  BrowserTabId,
  Rect,
} from '../../contracts/bridge'

// what the person-tab manager needs from a
// browser view, as small interfaces: the manager's rules run in plain Node against fakes, and
// `browser-electron.ts` builds the real view (no preload, no CDP).

export interface PersonViewState {
  readonly url: string
  readonly title: string
  readonly loading: boolean
  readonly canGoBack: boolean
  readonly canGoForward: boolean
}

/** One browser page's view: a `WebContentsView` in production (no preload, no CDP), a fake in specs. */
export interface PersonView {
  state(): PersonViewState
  /** Starts loading; a failed load shows the browser's own error page, so nothing rejects. */
  load(url: string): void
  back(): void
  forward(): void
  reload(): void
  stop(): void
  /** In the window (DIP), above the main view. */
  place(rect: Rect): void
  /** Out of the window (not drawn); the page keeps running. */
  unplace(): void
  /** Gone: closed and out of the window. Its partition is untouched (see `PersonViews.wipe`). */
  destroy(): void
}

export interface PersonViewHooks {
  /** The page's state changed (title, address, loading, history). */
  changed(): void
  /** the page asked for a window. */
  popup(url: string): void
  /** a download was saved; the file name only (never the folder). */
  downloaded(name: string): void
  /** The page's renderer died. */
  crashed(): void
}

export interface PersonViews {
  create(o: {
    readonly id: BrowserTabId
    readonly partition: string
    readonly hooks: PersonViewHooks
  }): PersonView
  /**
   * empties a partition's storage, cache and HTTP auth (a Private tab's once its last
   * tab closed; the person's profile at an account boundary). Rejects when it could not.
   */
  wipe(partition: string): Promise<void>
}

export interface PersonPlacement {
  /** The main view's viewport in CSS px. */
  viewport(): { width: number; height: number }
  zoom(): number
  offset(): { x: number; y: number }
}

export interface PersonTabsDeps {
  readonly views: PersonViews
  readonly placement: PersonPlacement
  readonly uuid?: () => string
  /** where non-private tabs are kept between runs; none in a spec that doesn't care. */
  readonly store?: BrowserStore
  /** The clock, in ms; for the rate-limited log line. */
  readonly now?: () => number
  /** An event code only: never a URL, a title or a chat's id. */
  readonly log?: (code: string) => void
}

export type PersonFailure = { readonly code: 'invalid' | 'not_found' | 'busy' }
export type PersonAnswer<T> = T | PersonFailure

export interface PersonTabs {
  /** this chat's tabs, live and sleeping, in the order they were opened. */
  list(threadId: string): BrowserTab[]
  /** Pages open now, in every chat: a sleeping or crashed tab holds nothing typed. */
  awake(): number
  open(o: BrowserOpen): PersonAnswer<{ id: BrowserTabId }>
  navigate(id: BrowserTabId, url: string): PersonAnswer<null>
  back(id: BrowserTabId): PersonAnswer<null>
  forward(id: BrowserTabId): PersonAnswer<null>
  reload(id: BrowserTabId): PersonAnswer<null>
  stop(id: BrowserTabId): PersonAnswer<null>
  show(id: BrowserTabId, rect: Rect): PersonAnswer<null>
  hide(id: BrowserTabId): PersonAnswer<null>
  close(id: BrowserTabId): PersonAnswer<null>
  /** A main-frame navigation of the main view: nothing stays over the next page. */
  hideAll(): void
  /** Heard by the main view only. */
  onChange(fn: (e: BrowserChanged) => void): () => void
  /** The app quits: every view closed, every Private partition wiped. */
  dispose(): void
}

/** The manager itself, for the account gate (`account-tabs.ts`) only. */
export interface PersonTabsCore extends PersonTabs {
  /** the account's saved tabs come back asleep. */
  restore(saved: SavedTabs): void
  /**
   * an account boundary. The file deleted, every view closed, the person's profile and
   * every Private partition emptied, each step on its own; true only when every step succeeded.
   */
  wipeAll(): Promise<boolean>
}

/** what the shell holds: the tabs, answered only for the account they belong to. */
export interface AccountTabs extends PersonTabs {
  /** The page's account changed (`app.account`, or the page went); a boundary wipes. */
  account(a: PageAccount): Promise<void>
}
