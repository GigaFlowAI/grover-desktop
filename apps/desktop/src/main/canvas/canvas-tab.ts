import { randomUUID } from 'node:crypto'
import { rectIsVisible, type CanvasOpen, type CanvasSent, type Rect } from '../../contracts/bridge'
import { canvasAddress, canvasPageSendSchema, canvasWords } from '../../contracts/canvas-address'
import { scaleRect } from '../shell/placement.rules'

// the canvas tab, its own kind of tab. One at a time
// (the open chat's), outside the `TabManager` and `MAX_LIVE_TABS` (work tabs exist only because the
// cloud opened them; this one exists because the person opened a chat). It shows only its chat's
// keyed canvas address, in its own in-memory partition per chat (made once per chat and run, its
// storage wiped each time the tab closes: Electron never frees a session), and the page's one way out is
// `groverCanvas.send`: checked here to come from this tab's top frame on its canvas address, held
// to 1–280 characters, and capped at 1 a second and 20 a minute, then handed to the main view only.
// No Electron here: `canvas-electron.ts` builds the real view (through `secureView()`) and
// this runs in a plain Node spec against a fake one.

/** the canvas tab's partition prefix: in memory (no `persist:`), never the app's or `me`. */
const CANVAS_PREFIX = 'grover-canvas-'

export const canvasPartition = (uuid: string = randomUUID()): string => `${CANVAS_PREFIX}${uuid}`

/** True only for a canvas tab's own in-memory partition. */
export const isCanvasPartition = (p: string): boolean =>
  p.startsWith(CANVAS_PREFIX) && /^[0-9a-f-]{8,}$/i.test(p.slice(CANVAS_PREFIX.length))

/** One canvas page's view: a `WebContentsView` in production, a fake in specs. */
export interface CanvasView {
  /** Its `webContents` id: how a message from its page is told apart from any other. */
  readonly contentsId: number
  load(url: string): Promise<void>
  /** In the window (DIP), above the main view. */
  place(rect: Rect): void
  /** Out of the window (not drawn). */
  unplace(): void
  /** Gone: closed, its partition's storage wiped, its guard released. */
  destroy(): void
}

export interface CanvasViews {
  /** `gone`: the page's renderer died; the tab closes rather than stay blank. */
  create(o: {
    readonly threadId: string
    readonly partition: string
    readonly gone: () => void
  }): CanvasView
}

export interface CanvasPlacement {
  /** The main view's viewport in CSS px. */
  viewport(): { width: number; height: number }
  zoom(): number
  offset(): { x: number; y: number }
}

export interface CanvasTabDeps {
  readonly origin: string
  readonly views: CanvasViews
  readonly placement: CanvasPlacement
  readonly now?: () => number
  readonly uuid?: () => string
  readonly log?: (event: string) => void
}

/** Who sent a message on the canvas page's channel (built by the main process from the event). */
export interface CanvasSender {
  readonly contentsId: number
  readonly isMainFrame: boolean
  readonly url: string
}

export type CanvasAnswer = null | { code: 'invalid' | 'not_found' }

export interface CanvasTab {
  open(o: CanvasOpen): CanvasAnswer
  show(rect: Rect): CanvasAnswer
  hide(): CanvasAnswer
  close(): CanvasAnswer
  /** The open chat, or null. */
  current(): string | null
  onSend(fn: (sent: CanvasSent) => void): () => void
  /** a message on the canvas page's channel; true when it was handed to the main view. */
  receive(sender: CanvasSender, raw: unknown): boolean
}

/** at most 1 a second and 20 a minute. */
export const SEND_GAP_MS = 1_000
export const SEND_PER_MINUTE = 20

export function sendLimit(now: () => number = Date.now): () => boolean {
  const times: number[] = []
  return () => {
    const t = now()
    while (times.length > 0 && t - (times[0] ?? 0) >= 60_000) times.shift()
    const last = times[times.length - 1]
    if (last !== undefined && t - last < SEND_GAP_MS) return false
    if (times.length >= SEND_PER_MINUTE) return false
    times.push(t)
    return true
  }
}

export function createCanvasTab(d: CanvasTabDeps): CanvasTab {
  const log = (e: string): void => {
    try {
      d.log?.(e)
    } catch {
      // a failing logger never changes the answer
    }
  }
  const allow = sendLimit(d.now)
  const listeners = new Set<(sent: CanvasSent) => void>()
  let open: { threadId: string; view: CanvasView } | null = null
  const partitions = new Map<string, string>()

  const end = (): void => {
    const was = open
    open = null
    if (!was) return
    was.view.unplace()
    was.view.destroy()
  }

  return {
    open({ threadId, url }) {
      // only this chat's keyed canvas address, on the Grover origin.
      if (!canvasAddress(url, d.origin, threadId)) {
        log('canvas_open_refused')
        return { code: 'invalid' }
      }
      if (open?.threadId !== threadId) {
        end()
        let partition = partitions.get(threadId)
        if (!partition) {
          partition = canvasPartition(d.uuid?.())
          partitions.set(threadId, partition)
        }
        const view = d.views.create({
          threadId,
          partition,
          gone: () => {
            if (open?.view !== view) return
            log('canvas_gone')
            end()
          },
        })
        open = { threadId, view }
      }
      // A newer version (or a fresh key) reloads the same tab; scroll and form state are lost.
      void open.view.load(url).catch(() => log('canvas_load_failed'))
      return null
    },
    show(rect) {
      if (!open) return { code: 'not_found' }
      if (!rectIsVisible(rect, d.placement.viewport())) open.view.unplace()
      else open.view.place(scaleRect(rect, d.placement.zoom(), d.placement.offset()))
      return null
    },
    hide() {
      open?.view.unplace()
      return null
    },
    close() {
      end()
      return null
    },
    current: () => open?.threadId ?? null,
    onSend(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    receive(sender, raw) {
      const o = open
      // only this tab's top frame, on its own canvas address.
      if (
        !o ||
        sender.contentsId !== o.view.contentsId ||
        !sender.isMainFrame ||
        !canvasAddress(sender.url, d.origin, o.threadId)
      ) {
        log('canvas_send_refused')
        return false
      }
      const parsed = canvasPageSendSchema.safeParse(raw)
      const words = parsed.success ? canvasWords(parsed.data.words) : null
      if (words === null) {
        log('canvas_send_invalid')
        return false
      }
      if (!allow()) {
        log('canvas_send_flood') // dropped
        return false
      }
      const sent: CanvasSent = { threadId: o.threadId, words }
      for (const l of listeners) {
        try {
          l(sent)
        } catch {
          log('canvas_send_listener_failed')
        }
      }
      return true
    },
  }
}
