import type { Rect } from '../contracts/bridge'
import {
  createCanvasTab,
  type CanvasTab,
  type CanvasView,
  type CanvasViews,
} from '../main/canvas/canvas-tab'

// canvas views in memory, for the canvas tab's specs and the
// fake bridge host. Each records what it loaded, where it was placed and whether it was destroyed.

export interface FakeCanvasView extends CanvasView {
  readonly threadId: string
  readonly partition: string
  readonly loads: string[]
  /** The rect it is drawn at, or null when it is out of the window. */
  placed: Rect | null
  destroyed: boolean
  /** Its renderer dies (as `render-process-gone`). */
  crash(): void
}

export interface FakeCanvasViews extends CanvasViews {
  readonly made: FakeCanvasView[]
}

export function fakeCanvasViews(): FakeCanvasViews {
  const made: FakeCanvasView[] = []
  let next = 100
  return {
    made,
    create({ threadId, partition, gone }) {
      const v: FakeCanvasView = {
        contentsId: next++,
        threadId,
        partition,
        loads: [],
        placed: null,
        destroyed: false,
        load(url) {
          v.loads.push(url)
          return Promise.resolve()
        },
        place(rect) {
          v.placed = rect
        },
        unplace() {
          v.placed = null
        },
        destroy() {
          v.destroyed = true
        },
        crash: gone,
      }
      made.push(v)
      return v
    },
  }
}

/** A canvas tab over in-memory views, at zoom 1 in a 1280×800 viewport. */
export function fakeCanvasTab(origin: string, views: CanvasViews = fakeCanvasViews()): CanvasTab {
  return createCanvasTab({
    origin,
    views,
    placement: {
      viewport: () => ({ width: 1280, height: 800 }),
      zoom: () => 1,
      offset: () => ({ x: 0, y: 0 }),
    },
  })
}
