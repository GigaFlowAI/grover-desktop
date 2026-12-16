import { session, type BaseWindow, type WebContents, type WebContentsView } from 'electron'
import { mkdirSync } from 'node:fs'
import type { Rect } from '../../contracts/bridge'
import { isPersonInput } from './person-input'
import { secureView } from '../shell/secure-view'
import { Cdp } from './cdp'
import { saveDownload } from './downloads'
import { HOST_PARTITION, assertTabPartition } from './partitions'
import { guardViewPage } from './view-guard'
import type { Pane, PaneEvent, PaneFactory, PaneOptions, TabHost } from './types'

// the Electron side. A tab view is built by
// `secureView()`. A tab view has no preload, no Node, a sandbox, and a session that is never
// the app's.

const views = new WeakMap<Pane, WebContentsView>()
const ERR_ABORTED = -3
const PARK = 20_000
const HISTORY_WAIT_MS = 15_000

class ElectronPane implements Pane {
  readonly cdp: Cdp
  readonly view: WebContentsView
  private readonly wc: WebContents
  private readonly listeners = new Map<PaneEvent, Set<() => void>>()
  private readonly offs: (() => void)[] = []
  private gone = false
  /** a view page's partition may be shared by its session's pages: the session wipes it. */
  private readonly sharedPartition: boolean

  constructor(o: PaneOptions) {
    this.sharedPartition = o.view !== undefined
    assertTabPartition(o.partition)
    this.view = secureView({ partition: o.partition }) // the one place a view is built
    this.wc = this.view.webContents
    views.set(this, this.view)
    this.cdp = new Cdp(this.wc.debugger)

    const ses = this.wc.session
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
    // no dialog and no opening; the file lands under the tab's folder.
    const onDownload = (_e: unknown, item: Electron.DownloadItem, from: WebContents): void => {
      if (from.id !== this.wc.id) return
      if (o.view) {
        // a view page never downloads; the step that asked says `download_refused`.
        item.cancel()
        this.listeners.get('download_refused')?.forEach((l) => l())
        return
      }
      try {
        mkdirSync(o.downloadsDir, { recursive: true })
        saveDownload(item, o.downloadsDir)
      } catch {
        item.cancel() // never fall back to Electron's save dialog
      }
    }
    ses.on('will-download', onDownload)
    this.offs.push(() => ses.removeListener('will-download', onDownload))
    // every request of a view page (navigations, redirects, sub-resources) meets the rule.
    // A worker's request (no page id) in an `ephemeral` partition, which holds view pages only,
    // meets it too; `me` is shared with work tabs, so there it can't be told apart (debt entry).
    if (o.view) {
      const viewOnly = !o.partition.startsWith('persist:')
      this.offs.push(guardViewPage(ses, this.wc.id, o.view.blocked, undefined, { viewOnly }))
    }

    // a page cannot make a tab of its own; a window it asks for opens in this one.
    this.wc.setWindowOpenHandler(({ url }) => {
      if (/^https?:\/\//i.test(url)) void this.wc.loadURL(url).catch(() => undefined)
      return { action: 'deny' }
    })
    const tell = (e: PaneEvent) => () => this.listeners.get(e)?.forEach((l) => l())
    for (const ev of [
      'page-title-updated',
      'did-navigate',
      'did-navigate-in-page',
      'did-start-loading',
      'did-stop-loading',
    ] as const) {
      this.wc.on(ev as 'did-navigate', tell('changed'))
    }
    this.wc.on('did-navigate', tell('navigated'))
    this.wc.on('render-process-gone', tell('crashed'))
    // Chromium lets DevTools share the session, so the detach event may never come.
    this.wc.on('devtools-opened', tell('devtools'))
    // the person's click, key or scroll (the manager keeps only the shown tab's).
    const input = tell('input')
    this.wc.on('input-event', (_e, ev) => {
      if (isPersonInput(ev.type)) input()
    })
  }

  url = (): string => (this.gone ? '' : this.wc.getURL())
  title = (): string => (this.gone ? '' : this.wc.getTitle())
  loading = (): boolean => !this.gone && this.wc.isLoading()

  async loadURL(url: string): Promise<void> {
    try {
      await this.wc.loadURL(url)
    } catch (e) {
      if ((e as { errno?: number }).errno === ERR_ABORTED) return
      throw e
    }
  }

  async history(step: 'back' | 'forward' | 'reload'): Promise<void> {
    const h = this.wc.navigationHistory
    if (step === 'back' && !h.canGoBack()) throw new Error('no page to go back to')
    if (step === 'forward' && !h.canGoForward()) throw new Error('no page to go forward to')
    let off = (): void => undefined
    const done = new Promise<void>((resolve) => {
      const l = (): void => resolve()
      this.wc.once('did-stop-loading', l)
      off = () => this.wc.removeListener('did-stop-loading', l)
    })
    const timer = new Promise<void>((resolve) => setTimeout(resolve, HISTORY_WAIT_MS).unref())
    if (step === 'reload') this.wc.reload()
    else if (step === 'back') h.goBack()
    else h.goForward()
    await Promise.race([done, timer]).finally(off)
  }

  setBackgroundThrottling(allowed: boolean): void {
    if (!this.gone) this.wc.setBackgroundThrottling(allowed)
  }

  on(event: PaneEvent, listener: () => void): () => void {
    const set = this.listeners.get(event) ?? new Set()
    set.add(listener)
    this.listeners.set(event, set)
    return () => void set.delete(listener)
  }

  destroy(): void {
    if (this.gone) return
    this.gone = true
    this.listeners.clear()
    this.offs.forEach((f) => f())
    const ephemeral = !this.wc.session.isPersistent()
    const ses = this.wc.session
    this.cdp.release()
    if (!this.wc.isDestroyed()) this.wc.close()
    // gone with the tab (a view session's shared partition is wiped by the session).
    if (ephemeral && !this.sharedPartition) void ses.clearStorageData().catch(() => undefined)
  }
}

export const electronPanes: PaneFactory = { create: (o) => new ElectronPane(o) }

/** A host that draws a shown pane in `window`, above what is already there. */
export function windowHost(window: BaseWindow): TabHost {
  const hosted = new Set<WebContentsView>()
  const host = (view: WebContentsView): void => {
    if (hosted.has(view)) return
    hosted.add(view)
    window.contentView.addChildView(view)
  }
  return {
    place(pane: Pane, rect: Rect): void {
      const view = views.get(pane)
      if (!view) return
      window.contentView.addChildView(view) // adding again moves it to the top
      hosted.add(view)
      view.setVisible(true)
      view.setBounds({
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      })
    },
    remove(pane: Pane): void {
      const view = views.get(pane)
      if (!view) return
      host(view)
      // Parked far outside the window, still "visible": a view hidden with setVisible(false) stops
      // painting and its screenshots never answer, but the agent's steps go on.
      view.setVisible(true)
      view.setBounds({ x: -PARK, y: -PARK, width: 1280, height: 800 })
    },
    release(pane: Pane): void {
      const view = views.get(pane)
      if (view && hosted.delete(view)) window.contentView.removeChildView(view)
    },
  }
}

/**
 * empties the host profile (`persist:grover-tabs-me`): cookies and storage, the
 * cache, and any HTTP auth, all finished before it resolves. Only that partition, never the app's.
 */
export async function wipeHostProfile(partition: string = HOST_PARTITION): Promise<void> {
  if (partition !== HOST_PARTITION) throw new Error('only the host profile is wiped here')
  const ses = session.fromPartition(partition)
  await Promise.all([ses.clearStorageData(), ses.clearCache(), ses.clearAuthCache()])
}
