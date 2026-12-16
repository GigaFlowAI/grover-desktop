import { canvasRequestAllowed } from '../../contracts/canvas-address'
import type { RequestSession } from '../tabs/view-guard'

// defence in depth beside the served CSP. The canvas tab runs
// in its own in-memory partition, and that partition lets through only its canvas address and the
// page's own `data:`; every other request (a fetch, an outside image or script, a navigation off
// the canvas, a worker's request with no page) is cancelled. Copies `view-guard.ts`'s pattern
// (Electron keeps one `onBeforeRequest` listener per session) with an allow-list, not a block-list.
// No Electron import, so the rule runs in a plain Node spec against a fake session.

export interface CanvasGuardTarget {
  readonly origin: string
  readonly threadId: string
}

const guarded = new WeakMap<object, { target: CanvasGuardTarget | null }>()

/**
 * holds a canvas partition's every request to its canvas address and `data:`. Installs the
 * session's one listener on first use; a later call (the same partition, a reload) retargets it.
 * The returned function stops allowing anything (the tab closed): every request is then refused.
 */
export function guardCanvas(session: RequestSession, target: CanvasGuardTarget): () => void {
  let g = guarded.get(session)
  if (!g) {
    const made: { target: CanvasGuardTarget | null } = { target: null }
    g = made
    guarded.set(session, made)
    session.webRequest.onBeforeRequest((details, callback) => {
      const t = made.target
      const ok = t !== null && canvasRequestAllowed(details.url, t.origin, t.threadId)
      callback({ cancel: !ok })
    })
  }
  g.target = { origin: target.origin, threadId: target.threadId }
  const held = g
  return () => void (held.target = null)
}
