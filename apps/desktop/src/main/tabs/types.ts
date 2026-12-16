import type { Rect } from '../../contracts/bridge'
import type { Cdp } from './cdp'

// what the `TabManager` needs from Chromium,
// as small interfaces. The manager and its rules run in plain Node under Jest against fakes; the
// Electron adapter (`electron.ts`) builds each view through `secureView()`.

/** `navigated`: a new main-frame page loaded (not a hash change). `devtools`: someone opened DevTools on the view; the agent's attach is not theirs to share. `input`: the person clicked, typed or scrolled in it. */
export type PaneEvent =
  'changed' | 'navigated' | 'crashed' | 'devtools' | 'download_refused' | 'input'

/** One tab's live page: a `WebContentsView` in production. It has no preload and no bridge. */
export interface Pane {
  readonly cdp: Cdp
  url(): string
  title(): string
  loading(): boolean
  /** Resolves once the page has loaded; rejects with the reason a navigation failed. */
  loadURL(url: string): Promise<void>
  history(step: 'back' | 'forward' | 'reload'): Promise<void>
  /** a hidden tab keeps running; throttling is off only while a step runs. */
  setBackgroundThrottling(allowed: boolean): void
  on(event: PaneEvent, listener: () => void): () => void
  destroy(): void
}

export interface PaneOptions {
  readonly tabId: string
  /** `persist:grover-tabs-me` or `grover-tab-<uuid>`, never the app's. */
  readonly partition: string
  /** where this tab's downloads go. */
  readonly downloadsDir: string
  /**
   * a view page. Every request it makes is held to the address rule
   * with `blocked`; a download is cancelled (`download_refused`) and a file chooser never opens.
   * Its partition may be shared by the session's pages, so closing it never wipes the partition
   * (the session's close does).
   */
  readonly view?: { readonly blocked: readonly string[] }
}

export interface PaneFactory {
  create(options: PaneOptions): Pane
}

/** Where a shown pane is drawn: the main window. `place` moves it above the main view. */
export interface TabHost {
  place(pane: Pane, rect: Rect): void
  /** Not shown: the view stays in the window, parked, so the page keeps rendering. */
  remove(pane: Pane): void
  /** The tab is gone: the view leaves the window. */
  release(pane: Pane): void
}
