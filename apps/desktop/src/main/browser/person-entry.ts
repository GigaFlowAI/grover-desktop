import type { BrowserTab, BrowserTabId } from '../../contracts/bridge'
import type { PersonView } from './person-view'

// one person tab's entry and what the bridge is told of it.

export interface Entry {
  readonly id: BrowserTabId
  readonly threadId: string
  readonly private: boolean
  readonly partition: string
  url: string
  title: string
  view: PersonView | null
  /** The renderer died: only an explicit reload wakes it, never a show. */
  crashed: boolean
  shown: boolean
  /** the last file saved, shown as a note; never saved to disk with the tabs. */
  download?: { name: string; at: number }
  /** When it was last shown or hidden from view, for the least-recently-shown rule. */
  stamp: number
}

export const personTabOf = (e: Entry): BrowserTab => {
  const s = e.view?.state()
  return {
    id: e.id,
    threadId: e.threadId,
    title: (s ? s.title || e.title : e.title).slice(0, 300),
    url: (s ? s.url || e.url : e.url).slice(0, 2000),
    loading: s?.loading ?? false,
    canGoBack: s?.canGoBack ?? false,
    canGoForward: s?.canGoForward ?? false,
    private: e.private,
    sleeping: e.view === null,
    shown: e.shown,
    ...(e.download ? { download: e.download } : {}),
  }
}

/** Keeps what the page said, so a sleeping tab still has its address and title. */
export const remember = (e: Entry): void => {
  const s = e.view?.state()
  if (!s) return
  if (s.url) e.url = s.url
  if (s.title) e.title = s.title
}

/** Puts the tab to sleep: its view is closed, its address and title kept. */
export const sleep = (e: Entry): void => {
  remember(e)
  e.view?.unplace()
  e.view?.destroy()
  e.view = null
  e.shown = false
}
