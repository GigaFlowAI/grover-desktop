import type { ViewInputEvent } from '@grover/device-protocol'
import type { Cdp } from './cdp'
import type { Pane } from './types'

// what a tab does differently when it is a
// page of Grover's view. Its file chooser is intercepted, so no dialog ever opens; a download it
// starts is cancelled by the pane and the step that caused it fails `download_refused`; and the
// person's own pointer, keys and text reach it as `Input.*` events (through `Cdp` only).

/** CDP's modifier bits: Alt 1, Ctrl 2, Meta 4, Shift 8. */
export function inputModifiers(mods: readonly ('shift' | 'ctrl' | 'alt' | 'meta')[]): number {
  const bit = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const
  return mods.reduce((n, m) => n | bit[m], 0)
}

/**
 * one input event. A pointer's 0–1 fractions are mapped onto the page's CSS viewport; a
 * key is one key event (a printable key carries its text); text is inserted as typed.
 */
export async function sendViewInput(cdp: Cdp, e: ViewInputEvent): Promise<void> {
  if (e.kind === 'text') {
    await cdp.send('Input.insertText', { text: e.text })
    return
  }
  if (e.kind === 'key') {
    const printable = e.key.length === 1 && !e.modifiers.some((m) => m !== 'shift')
    await cdp.send('Input.dispatchKeyEvent', {
      type: e.action === 'up' ? 'keyUp' : printable ? 'keyDown' : 'rawKeyDown',
      key: e.key,
      code: e.code,
      modifiers: inputModifiers(e.modifiers),
      ...(e.action === 'down' && printable ? { text: e.key } : {}),
    })
    return
  }
  const m = await cdp.send<{
    cssVisualViewport: { clientWidth: number; clientHeight: number }
  }>('Page.getLayoutMetrics')
  const x = e.x * Math.max(1, m.cssVisualViewport.clientWidth)
  const y = e.y * Math.max(1, m.cssVisualViewport.clientHeight)
  if (e.action === 'wheel') {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
    })
    return
  }
  const type = { down: 'mousePressed', up: 'mouseReleased', move: 'mouseMoved' }[e.action]
  await cdp.send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button: e.action === 'move' ? 'none' : e.button,
    ...(e.action === 'move' ? {} : { clickCount: 1 }),
  })
}

/** a view page's file chooser and downloads (nothing changes for a work tab). */
export class ViewPage {
  private refused = false
  constructor(
    pane: Pane,
    private readonly view: boolean,
    /** The step's failure when the page tried a download (`download_refused`). */
    private readonly refusal: () => Error,
  ) {
    if (view) pane.on('download_refused', () => void (this.refused = true))
  }

  /** No file chooser ever opens on the page (CDP intercepts it and nothing answers it). */
  async start(cdp: Cdp): Promise<void> {
    if (this.view) await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true })
  }

  /** Runs a step; on a view page it fails when the page tried a download meanwhile. */
  async step<T>(run: () => Promise<T>): Promise<T> {
    this.refused = false
    const out = await run()
    if (this.refused) throw this.refusal()
    return out
  }
}
