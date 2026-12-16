import { rectIsVisible, type Rect, type TabId } from '../../contracts/bridge'
import type { TabsPort } from '../../contracts/tabs'

// where the web app's rectangle lands in the window.
// The tabs port adds and removes the view; the shell decides when, and where: scaled by the main
// view's zoom, one tab at a time, the latest rect at most once per frame, and hidden when the rect
// has no area or is off-screen, and on a main-frame navigation or reload.

export type Placed = { ok: true } | { ok: false; code: 'not_found' | 'invalid' }

export interface PlacerDeps {
  readonly tabs: TabsPort
  /** The main view's viewport in CSS px. */
  viewport(): { width: number; height: number }
  /** The main view's zoom factor. */
  zoom(): number
  /** Where the main view sits in the window (DIP). */
  offset(): { x: number; y: number }
  /** Runs `fn` on the next frame; returns what cancels it. */
  nextFrame(fn: () => void): () => void
}

export interface Placer {
  show(id: TabId, rect: Rect): Promise<Placed>
  hide(id: TabId): Promise<Placed>
  /** main-frame navigation or reload: nothing stays over the page. */
  hideAll(): Promise<void>
  /** The tab this placer last showed, or null (input is reported for it only). */
  shown(): TabId | null
}

export const scaleRect = (r: Rect, zoom: number, offset: { x: number; y: number }): Rect => ({
  x: Math.round(r.x * zoom + offset.x),
  y: Math.round(r.y * zoom + offset.y),
  width: Math.round(r.width * zoom),
  height: Math.round(r.height * zoom),
})

const outcome = (r: { ok: true } | { ok: false; code: string }): Placed =>
  r.ok ? { ok: true } : { ok: false, code: r.code === 'not_found' ? 'not_found' : 'invalid' }

export function createPlacer(d: PlacerDeps): Placer {
  let pending: { id: TabId; rect: Rect; waiters: Array<(p: Placed) => void> } | null = null
  let cancelFrame: (() => void) | null = null
  let shown: TabId | null = null
  let generation = 0 // a hide while a show is in flight wins

  const drop = (result: Placed): void => {
    cancelFrame?.()
    cancelFrame = null
    const p = pending
    pending = null
    p?.waiters.forEach((w) => w(result))
  }

  const apply = async (): Promise<void> => {
    const p = pending
    cancelFrame = null
    pending = null
    if (!p) return
    // The rect may have gone off-screen between the call and the frame (a resize).
    const visible = rectIsVisible(p.rect, d.viewport())
    const at = generation
    const res = visible
      ? await d.tabs.show(p.id, scaleRect(p.rect, d.zoom(), d.offset()))
      : await d.tabs.hide(p.id)
    const placed = outcome(res)
    if (visible && placed.ok && at !== generation) await d.tabs.hide(p.id)
    else if (visible && placed.ok) shown = p.id
    else if (shown === p.id) shown = null
    p.waiters.forEach((w) => w(placed))
  }

  return {
    show(id, rect) {
      if (!rectIsVisible(rect, d.viewport())) return this.hide(id)
      return new Promise<Placed>((resolve) => {
        if (pending) {
          pending.id = id // the latest call wins: one tab at a time, one rect
          pending.rect = rect
          pending.waiters.push(resolve)
        } else {
          pending = { id, rect, waiters: [resolve] }
        }
        cancelFrame ??= d.nextFrame(() => void apply())
      })
    },
    async hide(id) {
      generation++
      if (pending?.id === id) drop({ ok: true })
      const res = outcome(await d.tabs.hide(id))
      if (shown === id) shown = null
      return res
    },
    async hideAll() {
      generation++
      drop({ ok: true })
      const ids = new Set<TabId>(shown ? [shown] : [])
      for (const t of await d.tabs.list()) if (t.shown) ids.add(t.id)
      shown = null
      await Promise.all([...ids].map((id) => d.tabs.hide(id)))
    },
    shown: () => shown,
  }
}
