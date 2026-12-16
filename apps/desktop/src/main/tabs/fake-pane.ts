import type { Rect } from '../../contracts/bridge'
import { Cdp, type DebuggerLike } from './cdp'
import type { Pane, PaneEvent, PaneFactory, PaneOptions, TabHost } from './types'

// Specs only: a pane and a debugger that run in plain
// Node, so the manager's rules are tested without Chromium.

export class FakeDebugger implements DebuggerLike {
  attached = false
  attaches = 0
  readonly sent: { method: string; params?: object }[] = []
  /** A scripted answer per method; any other method answers `{}`. */
  readonly answers = new Map<string, (params?: object) => unknown>()
  private detach_: ((e: unknown, reason: string) => void)[] = []
  attach(): void {
    this.attached = true
    this.attaches++
  }
  detach(): void {
    this.attached = false
  }
  isAttached(): boolean {
    return this.attached
  }
  sendCommand(method: string, params?: object): Promise<unknown> {
    this.sent.push({ method, ...(params ? { params } : {}) })
    if (!this.attached) return Promise.reject(new Error('not attached'))
    const a = this.answers.get(method)
    return Promise.resolve(a ? a(params) : {})
  }
  on(_event: 'detach', l: (e: unknown, reason: string) => void): this {
    this.detach_.push(l)
    return this
  }
  /** DevTools opened on the tab: Electron detaches the agent and says why. */
  devtoolsOpened(): void {
    this.attached = false
    this.detach_.forEach((l) => l({}, 'replaced_with_devtools'))
  }
}

export class FakePane implements Pane {
  readonly dbg = new FakeDebugger()
  readonly cdp = new Cdp(this.dbg)
  currentUrl = ''
  currentTitle = ''
  isLoading = false
  destroyed = false
  throttling = true
  throttleLog: boolean[] = []
  private readonly ls = new Map<PaneEvent, Set<() => void>>()
  constructor(readonly options: PaneOptions) {}
  url = (): string => this.currentUrl
  title = (): string => this.currentTitle
  loading = (): boolean => this.isLoading
  loadURL(url: string): Promise<void> {
    this.currentUrl = url
    this.currentTitle = new URL(url).host
    return Promise.resolve()
  }
  history(): Promise<void> {
    return Promise.resolve()
  }
  setBackgroundThrottling(allowed: boolean): void {
    this.throttling = allowed
    this.throttleLog.push(allowed)
  }
  on(event: PaneEvent, listener: () => void): () => void {
    const set = this.ls.get(event) ?? new Set()
    set.add(listener)
    this.ls.set(event, set)
    return () => void set.delete(listener)
  }
  emit(event: PaneEvent): void {
    this.ls.get(event)?.forEach((l) => l())
  }
  destroy(): void {
    this.destroyed = true
  }
}

export class FakePanes implements PaneFactory {
  readonly made: FakePane[] = []
  create(o: PaneOptions): FakePane {
    const p = new FakePane(o)
    this.made.push(p)
    return p
  }
}

export class FakeHost implements TabHost {
  readonly placed: { pane: Pane; rect: Rect }[] = []
  readonly removed: Pane[] = []
  place(pane: Pane, rect: Rect): void {
    this.placed.push({ pane, rect })
  }
  remove(pane: Pane): void {
    this.removed.push(pane)
  }
  readonly released: Pane[] = []
  release(pane: Pane): void {
    this.released.push(pane)
  }
}
