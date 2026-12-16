/* eslint-disable @typescript-eslint/require-await -- the fake keeps the port's async signatures */
import type { ViewInputEvent } from '@grover/device-protocol'
import type { Rect, TabId, TabView } from '../contracts/bridge'
import {
  MAX_LIVE_TABS,
  type ActResult,
  type CaptureResult,
  type SnapshotResult,
  type TabAction,
  type TabEvent,
  type TabFailure,
  type TabFailReason,
  type TabOpenInput,
  type TabOpenOptions,
  type TabsPort,
  tabActionSchema,
  tabOpenInputSchema,
} from '../contracts/tabs'

// an in-memory `TabsPort` for the shell and device specs (and
// the web canvas's bridge specs). It keeps the port's rules, not Chromium: at most 8 live tabs,
// one shown at a time, a ref valid only from the tab's last snapshot, no input
// recorded for a stale ref, an unknown id is `not_found`. Pages are plain data you give it.

/** A page the fake can "load": its title and its accessibility lines (`- button "Buy" [ref=e3]`). */
export interface FakePage {
  readonly title: string
  readonly lines: readonly string[]
  /** What `read` answers; defaults to the lines' names. */
  readonly text?: string
  /** this address is a download: a view page refuses it and stays where it was. */
  readonly download?: true
}

/** One input the fake accepted: what a spec asserts was (or was not) sent to the page. */
export interface FakeInput {
  readonly tab: TabId
  readonly action: TabAction
}

export interface FakeTabs extends TabsPort {
  /** Inputs accepted, in order; a `stale_ref` act is never in it. */
  readonly inputs: readonly FakeInput[]
  /** the view input events each tab took, in order. */
  readonly viewInputs: readonly { tab: TabId; event: ViewInputEvent }[]
  /** each tab's open options (its partition, whether it is a view page). */
  readonly opened: ReadonlyMap<TabId, TabOpenOptions>
  /** The tab shown now, with its rect. */
  shown(): { id: TabId; rect: Rect } | null
  /** a crash or a DevTools attach: the tab goes away and says why. */
  fail(id: TabId, reason: TabFailReason): void
  /** The page a url loads; any other url loads a page titled by its host. */
  setPage(url: string, page: FakePage): void
  /** the person clicks in the tab; heard by `onInput` only when it is shown (as Chromium's). */
  personInput(id: TabId): void
}

/** JPEG-shaped bytes (a start-of-image marker onward); enough to carry, size and compare. */
export const FAKE_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='

interface Live {
  id: TabId
  url: string
  title: string
  loading: boolean
  page: FakePage | null
  refs: Set<string> | null
}

const origin = (u: string): string => {
  try {
    const x = new URL(u)
    return x.origin + x.pathname
  } catch {
    return u
  }
}
const refsOf = (lines: readonly string[]): Set<string> =>
  new Set(lines.flatMap((l) => [...l.matchAll(/\[ref=(e\d+)\]/g)].map((m) => m[1] ?? '')))
const failure = (code: TabFailure['code']): TabFailure => ({ ok: false, code })

export function fakeTabs(pages: Record<string, FakePage> = {}): FakeTabs {
  const known = new Map(Object.entries(pages))
  const tabs = new Map<TabId, Live>()
  const inputs: FakeInput[] = []
  const viewInputs: { tab: TabId; event: ViewInputEvent }[] = []
  const opened = new Map<TabId, TabOpenOptions>()
  const listeners = new Set<(e: TabEvent) => void>()
  const inputListeners = new Set<(id: TabId) => void>()
  const viewIds = new Set<TabId>()
  let shownTab: { id: TabId; rect: Rect } | null = null
  let counter = 0

  const emit = (e: TabEvent): void => listeners.forEach((l) => l(e))
  const view = (t: Live): TabView => ({
    id: t.id,
    title: t.title,
    url: origin(t.url),
    loading: t.loading,
    shown: shownTab?.id === t.id,
  })
  const load = (t: Live, url: string): void => {
    t.url = url
    t.page = known.get(url) ?? null
    t.title = t.page?.title ?? (safeHost(url) || 'Untitled')
    t.refs = null
  }
  const changed = (t: Live): void => emit({ type: 'changed', tab: view(t) })

  return {
    inputs,
    viewInputs,
    opened,
    shown: () => shownTab,
    setPage: (url, page) => void known.set(url, page),
    personInput(id) {
      if (shownTab?.id === id) inputListeners.forEach((l) => l(id))
    },
    onInput(listener) {
      inputListeners.add(listener)
      return () => void inputListeners.delete(listener)
    },
    isViewPage: (id) => viewIds.has(id),
    fail(id, reason) {
      if (!tabs.delete(id)) return
      opened.delete(id)
      if (shownTab?.id === id) shownTab = null
      emit({ type: 'failed', id, reason })
    },
    async open(input: TabOpenInput, options: TabOpenOptions = {}) {
      if (!tabOpenInputSchema.safeParse(input).success) return failure('invalid')
      if (tabs.size >= MAX_LIVE_TABS) return failure('busy')
      const t: Live = {
        id: `t${++counter}`,
        url: '',
        title: '',
        loading: false,
        page: null,
        refs: null,
      }
      options.view?.onCreated?.(t.id)
      if (options.view) viewIds.add(t.id)
      load(t, input.url)
      tabs.set(t.id, t)
      opened.set(t.id, options)
      changed(t)
      return { ok: true, id: t.id }
    },
    list: async () => [...tabs.values()].map(view),
    async show(id, rect) {
      const t = tabs.get(id)
      if (!t) return failure('not_found')
      const before = shownTab?.id
      shownTab = { id, rect }
      if (before && before !== id) {
        const prev = tabs.get(before)
        if (prev) changed(prev)
      }
      changed(t)
      return { ok: true }
    },
    async hide(id) {
      const t = tabs.get(id)
      if (!t) return failure('not_found')
      if (shownTab?.id !== id) return { ok: true }
      shownTab = null
      changed(t)
      return { ok: true }
    },
    async input(id, event) {
      if (!tabs.has(id)) return failure('not_found')
      viewInputs.push({ tab: id, event })
      return { ok: true }
    },
    async close(id) {
      if (!tabs.delete(id)) return failure('not_found')
      opened.delete(id)
      if (shownTab?.id === id) shownTab = null
      emit({ type: 'closed', id })
      return { ok: true }
    },
    async act(id, action): Promise<ActResult> {
      const t = tabs.get(id)
      if (!t) return failure('not_found')
      if (!tabActionSchema.safeParse(action).success) return failure('invalid')
      if ('ref' in action && action.ref !== undefined && !t.refs?.has(action.ref)) {
        return failure('stale_ref')
      }
      if (action.type === 'navigate' && known.get(action.url)?.download && opened.get(id)?.view)
        return failure('download_refused')
      inputs.push({ tab: id, action })
      if (action.type === 'navigate') {
        load(t, action.url)
        changed(t)
      } else if (action.type === 'history') {
        t.refs = null // back, forward and reload make every ref stale
      }
      const data =
        action.type === 'read' ? (t.page?.text ?? t.page?.lines.join('\n') ?? '') : undefined
      return data === undefined
        ? { ok: true, url: origin(t.url), title: t.title }
        : { ok: true, url: origin(t.url), title: t.title, data }
    },
    async snapshot(id): Promise<SnapshotResult> {
      const t = tabs.get(id)
      if (!t) return failure('not_found')
      const lines = t.page?.lines ?? []
      t.refs = refsOf(lines)
      return { ok: true, url: origin(t.url), title: t.title, lines: [...lines] }
    },
    async capture(id, options): Promise<CaptureResult> {
      const t = tabs.get(id)
      if (!t) return failure('not_found')
      if (options.ref !== undefined && !t.refs?.has(options.ref)) return failure('stale_ref')
      const bytes = Buffer.from(FAKE_JPEG_BASE64, 'base64').length
      const base = { ok: true as const, url: origin(t.url), title: t.title }
      const shot = { jpeg: FAKE_JPEG_BASE64, width: 1, height: 1, bytes }
      if (options.ref === undefined) return { ...base, ...shot }
      const own = (t.page?.lines ?? []).filter((l) => l.includes(`[ref=${options.ref}]`))
      return { ...base, ...shot, landmark: own }
    },
    events(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}
