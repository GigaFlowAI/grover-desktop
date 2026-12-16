import { randomUUID } from 'node:crypto'
import type { Rect, TabId, TabView } from '../../contracts/bridge'
import { rectSchema } from '../../contracts/bridge'
import type { ViewInputEvent } from '@grover/device-protocol'
import {
  MAX_LIVE_TABS,
  TAB_IDLE_MS,
  tabActionSchema,
  tabOpenInputSchema,
  captureOptionsSchema,
  type ActResult,
  type CaptureOptions,
  type CaptureResult,
  type SnapshotResult,
  type TabAction,
  type TabEvent,
  type TabFailReason,
  type TabFailure,
  type TabOpenInput,
  type TabOpenOptions,
  type TabOpened,
  type TabsPort,
} from '../../contracts/tabs'
import { TabDriver, StepError } from './driver'
import { downloadsRoot, tabDownloadsDir } from './downloads'
import { assertNotBrowserPartition, partitionFor } from './partitions'
import type { Pane, PaneFactory, TabHost } from './types'
import { ViewPage } from './view-page'
import { codeOf, failure, originAndPath, toFailure } from './tab-failure'

export { originAndPath } from './tab-failure'

// the `TabsPort`.
// A tab exists only because `open` made it; at most `MAX_LIVE_TABS` are live; one
// is shown at a time; a tab that is idle for `TAB_IDLE_MS` closes `failed: idle`.

export interface TabManagerOptions {
  readonly panes: PaneFactory
  readonly host: TabHost
  readonly now?: () => number
  readonly downloadsRoot?: string
  /** How often idle tabs are looked for; 0 turns the sweep off (a spec calls `sweepIdle`). */
  readonly sweepMs?: number
  readonly log?: (event: string, fields?: Record<string, string | number | boolean>) => void
}

interface Tab {
  readonly id: TabId
  readonly pane: Pane
  /** The profile the tab runs in. */
  readonly partition: string
  readonly driver: TabDriver
  readonly title: string
  lastStep: number
  running: number
  /** Steps run one at a time per tab: each waits for the one before it. */
  queue: Promise<void>
  failedWith: TabFailReason | null
  /** a page of Grover's view has no file chooser and no download. */
  readonly viewPage: ViewPage
  /** Rejects when the tab is lost, so a step that is waiting on the page fails with the reason. */
  readonly lost: Promise<never>
  lose(reason: TabFailReason): void
  unsubscribe(): void
}

const LOAD_WAIT_MS = 15_000

export class TabManager implements TabsPort {
  private readonly tabs = new Map<TabId, Tab>()
  private readonly listeners = new Set<(e: TabEvent) => void>()
  private readonly inputListeners = new Set<(id: TabId) => void>()
  private readonly viewIds = new Set<TabId>()
  private shownId: TabId | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private readonly now: () => number

  constructor(private readonly o: TabManagerOptions) {
    this.now = o.now ?? Date.now
    const every = o.sweepMs ?? 60_000
    if (every > 0) {
      this.timer = setInterval(() => this.sweepIdle(), every)
      this.timer.unref()
    }
  }

  events(listener: (event: TabEvent) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** the shown tab's own input, never a step's (the shell rate-limits it). */
  onInput(listener: (id: TabId) => void): () => void {
    this.inputListeners.add(listener)
    return () => void this.inputListeners.delete(listener)
  }

  isViewPage(id: TabId): boolean {
    return this.viewIds.has(id)
  }

  private emit(e: TabEvent): void {
    for (const l of [...this.listeners]) l(e)
  }

  private view(t: Tab): TabView {
    return {
      id: t.id,
      title: (t.pane.title() || t.title).slice(0, 300),
      url: originAndPath(t.pane.url()).slice(0, 2000),
      loading: t.pane.loading(),
      shown: this.shownId === t.id,
    }
  }

  private changed(t: Tab): void {
    this.emit({ type: 'changed', tab: this.view(t) })
  }

  // the only way a tab comes to exist. the 9th is `busy`.
  async open(input: TabOpenInput, options: TabOpenOptions = {}): Promise<TabOpened> {
    if (!tabOpenInputSchema.safeParse(input).success) return failure('invalid')
    if (this.tabs.size >= MAX_LIVE_TABS) return failure('busy')
    const partition = options.partition ?? partitionFor(input.profile)
    assertNotBrowserPartition(partition) // never a person's browser profile
    const id = `tab-${randomUUID()}`
    options.view?.onCreated?.(id)
    if (options.view) this.viewIds.add(id) // ids are never reused, so it is never taken off
    const pane = this.o.panes.create({
      tabId: id,
      partition,
      downloadsDir: tabDownloadsDir(id, this.o.downloadsRoot ?? downloadsRoot()),
      ...(options.view ? { view: { blocked: [...options.view.blocked] } } : {}),
    })
    const driver = new TabDriver(pane, pane.cdp)
    let lose!: (r: TabFailReason) => void
    const lost = new Promise<never>((_, reject) => {
      lose = (r) => reject(new StepError(codeOf(r)))
    })
    lost.catch(() => undefined)
    const tab: Tab = {
      id,
      pane,
      partition,
      driver,
      title: input.title,
      lastStep: this.now(),
      running: 0,
      queue: Promise.resolve(),
      failedWith: null,
      viewPage: new ViewPage(pane, !!options.view, () => new StepError('download_refused')),
      lost,
      lose,
      unsubscribe: () => undefined,
    }
    // The tab counts and hears crashes and detaches from the first moment.
    this.tabs.set(id, tab)
    const offs = [
      pane.on('changed', () => {
        if (this.tabs.get(id) === tab) this.changed(tab)
      }),
      pane.on('navigated', () => driver.invalidate()), // a new page makes every ref stale
      pane.on('crashed', () => this.fail(tab, 'pane_crashed')),
      pane.on('devtools', () => this.fail(tab, 'debugger_detached')),
      pane.on('input', () => {
        if (this.shownId !== id) return
        // The person using a shown page keeps it: native use pulls no frame and takes no step.
        tab.lastStep = this.now()
        if (tab.running > 0) return
        for (const l of [...this.inputListeners]) l(id)
      }),
    ]
    tab.unsubscribe = () => offs.forEach((off) => off())
    pane.cdp.onDetach(() => this.fail(tab, 'debugger_detached'))
    let wait: ReturnType<typeof setTimeout> | undefined
    try {
      this.o.host.remove(pane) // parked, not shown: a hidden page still renders
      driver.attach()
      // The first navigation starts before the domains are enabled: a view with no page has no
      // renderer to answer. The open answers when the page has loaded, or after LOAD_WAIT_MS; a
      // failed load keeps the tab (the page shows the error).
      const loading = pane.loadURL(input.url)
      loading.catch(() => undefined)
      await driver.enable()
      await tab.viewPage.start(pane.cdp)
      this.changed(tab)
      await Promise.race([loading, new Promise((r) => (wait = setTimeout(r, LOAD_WAIT_MS)))]).catch(
        (e: unknown) =>
          this.o.log?.('tab_load_failed', { tab: id, error: String(e).slice(0, 200) }),
      )
    } catch (e) {
      if (!tab.failedWith) this.dispose(tab)
      this.o.log?.('tab_open_failed', { error: String(e).slice(0, 200) })
      return toFailure(tab, e)
    } finally {
      clearTimeout(wait)
    }
    if (tab.failedWith) return failure(codeOf(tab.failedWith)) // lost while it was opening
    return { ok: true, id }
  }

  list(): Promise<TabView[]> {
    return Promise.resolve([...this.tabs.values()].map((t) => this.view(t)))
  }

  show(id: TabId, rect: Rect): Promise<TabFailure | { ok: true }> {
    const t = this.tabs.get(id)
    if (!t) return Promise.resolve(failure('not_found'))
    if (!rectSchema.safeParse(rect).success) return Promise.resolve(failure('invalid'))
    const before = this.shownId ? this.tabs.get(this.shownId) : undefined
    if (before && before !== t) this.o.host.remove(before.pane)
    this.shownId = id
    this.o.host.place(t.pane, rect)
    if (before && before !== t) this.changed(before)
    this.changed(t)
    return Promise.resolve({ ok: true })
  }

  hide(id: TabId): Promise<TabFailure | { ok: true }> {
    const t = this.tabs.get(id)
    if (!t) return Promise.resolve(failure('not_found'))
    if (this.shownId === id) {
      this.shownId = null
      this.o.host.remove(t.pane) // the page keeps running
      this.changed(t)
    }
    return Promise.resolve({ ok: true })
  }

  close(id: TabId): Promise<TabFailure | { ok: true }> {
    const t = this.tabs.get(id)
    if (!t) return Promise.resolve(failure('not_found'))
    t.failedWith = 'idle' // a step still running answers not_found, like any call on a closed tab
    t.lose('idle')
    this.dispose(t)
    this.emit({ type: 'closed', id })
    return Promise.resolve({ ok: true })
  }

  /** Removes the tab and its view; the caller says why (closed, or failed with a reason). */
  private dispose(t: Tab): void {
    if (this.tabs.get(t.id) !== t) return
    this.tabs.delete(t.id)
    if (this.shownId === t.id) this.shownId = null
    t.unsubscribe()
    this.o.host.release(t.pane)
    t.pane.cdp.release()
    t.pane.destroy()
  }

  /** the tab goes away and the backend is told why. */
  private fail(t: Tab, reason: TabFailReason): void {
    if (this.tabs.get(t.id) !== t || t.failedWith) return
    t.failedWith = reason
    t.lose(reason)
    this.dispose(t)
    this.emit({ type: 'failed', id: t.id, reason })
  }

  /** the account's boundary closes every tab and view page that runs in `partition`. */
  closeInPartition(partition: string): void {
    for (const t of [...this.tabs.values()]) if (t.partition === partition) void this.close(t.id)
  }

  /** closes (and reports `idle`) every tab with no step for `TAB_IDLE_MS`. */
  sweepIdle(): void {
    const now = this.now()
    for (const t of [...this.tabs.values()]) {
      if (t.running === 0 && now - t.lastStep >= TAB_IDLE_MS) this.fail(t, 'idle')
    }
  }

  /** Stops the sweep and closes every view, without events. */
  disposeAll(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const t of [...this.tabs.values()]) this.dispose(t)
  }

  private async step<T>(
    id: TabId,
    run: (t: Tab) => Promise<T>,
  ): Promise<{ ok: true; value: T; tab: Tab } | TabFailure> {
    const t = this.tabs.get(id)
    if (!t) return failure('not_found')
    t.running++ // counted while it waits, so the idle sweep leaves the tab alone
    const before = t.queue
    let done!: () => void
    t.queue = new Promise<void>((r) => (done = r))
    try {
      await before
      if (this.tabs.get(id) !== t) return toFailure(t, undefined)
      t.lastStep = this.now()
      t.pane.setBackgroundThrottling(false) // only while a step runs
      const value = await Promise.race([run(t), t.lost])
      return { ok: true, value, tab: t }
    } catch (e) {
      return toFailure(t, e)
    } finally {
      t.running--
      t.lastStep = this.now()
      if (t.running === 0 && this.tabs.get(id) === t) t.pane.setBackgroundThrottling(true)
      done()
    }
  }

  async act(id: TabId, action: TabAction): Promise<ActResult> {
    if (!tabActionSchema.safeParse(action).success) return failure('invalid')
    const r = await this.step(id, (t) => t.viewPage.step(() => t.driver.act(action)))
    if (!r.ok) return r
    const t = r.tab
    this.changed(t)
    return {
      ok: true,
      url: originAndPath(t.pane.url()),
      title: t.pane.title().slice(0, 300),
      ...(r.value.data === undefined ? {} : { data: r.value.data }),
    }
  }

  async snapshot(id: TabId): Promise<SnapshotResult> {
    const r = await this.step(id, (t) => t.driver.snapshot())
    if (!r.ok) return r
    return {
      ok: true,
      url: originAndPath(r.tab.pane.url()),
      title: r.tab.pane.title().slice(0, 300),
      lines: r.value,
    }
  }

  /** the person's input to a view page, mapped onto its viewport by the driver. */
  async input(id: TabId, event: ViewInputEvent): Promise<TabFailure | { ok: true }> {
    const r = await this.step(id, (t) => t.driver.input(event))
    return r.ok ? { ok: true } : r
  }

  async capture(id: TabId, options: CaptureOptions): Promise<CaptureResult> {
    if (!captureOptionsSchema.safeParse(options).success) return failure('invalid')
    const r = await this.step(id, (t) => t.driver.capture(options))
    if (!r.ok) return r
    return {
      ok: true,
      url: originAndPath(r.tab.pane.url()),
      title: r.tab.pane.title().slice(0, 300),
      ...r.value,
    }
  }
}
