import type { ViewInputEvent } from '@grover/device-protocol'
import type { CaptureOptions, TabAction, TabFailureCode } from '../../contracts/tabs'
import { CdpDetached, type Cdp } from './cdp'
import { buildSnapshot, jpegSize, landmarkLines, type AxNode, type Snapshot } from './snapshot'
import type { Pane } from './types'
import { sendViewInput } from './view-page'

// what the tools do to a page, as CDP
// calls through `Cdp` only. No `evaluate` exists; the page is read through the
// accessibility tree and the shell's own helpers.

/** A step that cannot finish; `code` is what the port answers. */
export class StepError extends Error {
  constructor(
    readonly code: TabFailureCode,
    message?: string,
  ) {
    super(message ?? code)
  }
}

export interface ActOutcome {
  data?: string
}
export interface Shot {
  jpeg: string
  width: number
  height: number
  bytes: number
  landmark?: string[]
}

const KEYS: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Home: { key: 'Home', code: 'Home', vk: 36 },
  End: { key: 'End', code: 'End', vk: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', vk: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const MAX_READ = 200_000

export class TabDriver {
  private snap: Snapshot | null = null

  constructor(
    private readonly pane: Pane,
    private readonly cdp: Cdp,
  ) {}

  /** the one attach (protocol 1.3). */
  attach(): void {
    this.cdp.attach()
  }

  /**
   * The domains the driver reads. A view with no page yet has no renderer to answer, so this runs
   * after the first navigation has started.
   */
  async enable(): Promise<void> {
    for (const m of ['Page.enable', 'DOM.enable', 'Accessibility.enable', 'Overlay.enable']) {
      await this.cdp.send(m)
    }
  }

  /** the person's input to a view page (`view-page.ts`). */
  input(e: ViewInputEvent): Promise<void> {
    return sendViewInput(this.cdp, e)
  }

  /** A navigation, back, forward or reload makes every ref stale. */
  invalidate(): void {
    this.snap = null
    this.cdp.resetWorld()
  }

  async snapshot(): Promise<string[]> {
    const { nodes } = await this.cdp.send<{ nodes: AxNode[] }>('Accessibility.getFullAXTree')
    this.snap = buildSnapshot(nodes)
    return this.snap.lines.map((l) => l.text.slice(0, 500))
  }

  private backend(ref: string): number {
    const id = this.snap?.refs.get(ref)
    if (id === undefined) throw new StepError('stale_ref', `ref ${ref} is not in the last snapshot`)
    return id
  }

  /** Throws `stale_ref` when the node is gone from the page; nothing has been sent by then. */
  private async center(ref: string): Promise<{ id: number; x: number; y: number }> {
    const id = this.backend(ref)
    try {
      await this.cdp.send('DOM.scrollIntoViewIfNeeded', { backendNodeId: id })
      const { model } = await this.cdp.send<{ model: { content: number[] } }>('DOM.getBoxModel', {
        backendNodeId: id,
      })
      const q = model.content
      const x = ((q[0] ?? 0) + (q[2] ?? 0) + (q[4] ?? 0) + (q[6] ?? 0)) / 4
      const y = ((q[1] ?? 0) + (q[3] ?? 0) + (q[5] ?? 0) + (q[7] ?? 0)) / 4
      return { id, x, y }
    } catch (e) {
      if (e instanceof StepError || e instanceof CdpDetached) throw e
      throw new StepError('stale_ref', `ref ${ref} is gone from the page`)
    }
  }

  /** the highlight is drawn inside the view, so it shows in frames too. */
  private async highlight(backendNodeId: number): Promise<void> {
    await this.cdp.send('Overlay.highlightNode', {
      backendNodeId,
      highlightConfig: {
        showInfo: false,
        contentColor: { r: 55, g: 125, b: 255, a: 0.25 },
        borderColor: { r: 55, g: 125, b: 255, a: 0.9 },
      },
    })
  }

  private async unhighlight(): Promise<void> {
    await this.cdp.send('Overlay.hideHighlight').catch(() => undefined)
  }

  private async settle(): Promise<void> {
    await sleep(120)
    const until = Date.now() + 10_000
    while (this.pane.loading() && Date.now() < until) await sleep(50)
  }

  private async key(name: string): Promise<void> {
    const k = Object.hasOwn(KEYS, name) ? KEYS[name] : name.length === 1 ? undefined : null
    if (k === null) throw new StepError('invalid', `unknown key ${name}`)
    const def = k ?? {
      key: name,
      code: /^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : '',
      vk: name.toUpperCase().charCodeAt(0),
      text: name,
    }
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: def.text ? 'keyDown' : 'rawKeyDown',
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.vk,
      ...(def.text ? { text: def.text } : {}),
    })
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.vk,
    })
  }

  async act(action: TabAction): Promise<ActOutcome> {
    switch (action.type) {
      case 'navigate':
        this.invalidate()
        await this.pane.loadURL(action.url)
        return {}
      case 'history':
        this.invalidate()
        await this.pane.history(action.step)
        return {}
      case 'read': {
        const max = { max: MAX_READ }
        if (action.ref === undefined) return { data: await this.cdp.helper<string>('text', max) }
        const objectId = await this.cdp.objectFor(this.backend(action.ref))
        return { data: await this.cdp.helper<string>('text', max, objectId) }
      }
      case 'scroll': {
        if (action.ref === undefined) await this.cdp.helper('scroll', { to: action.to })
        else {
          const objectId = await this.cdp.objectFor(this.backend(action.ref))
          await this.cdp.helper('scroll', { to: action.to }, objectId)
        }
        return {}
      }
      case 'wait_for':
        return this.waitFor(action)
      case 'click': {
        const { id, x, y } = await this.center(action.ref)
        try {
          await this.highlight(id)
          for (const [type, extra] of [
            ['mouseMoved', {}],
            ['mousePressed', { button: 'left', clickCount: 1 }],
            ['mouseReleased', { button: 'left', clickCount: 1 }],
          ] as const) {
            await this.cdp.send('Input.dispatchMouseEvent', { type, x, y, ...extra })
          }
          await this.settle()
        } finally {
          await this.unhighlight()
        }
        return {}
      }
      case 'type': {
        const { id } = await this.center(action.ref)
        try {
          await this.highlight(id)
          await this.cdp.send('DOM.focus', { backendNodeId: id })
          await this.cdp.send('Input.dispatchKeyEvent', {
            type: 'rawKeyDown',
            key: 'a',
            code: 'KeyA',
            windowsVirtualKeyCode: 65,
            commands: ['selectAll'],
          })
          await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA' })
          await this.cdp.send('Input.insertText', { text: action.text })
          const objectId = await this.cdp.objectFor(id)
          const shown = await this.cdp.helper<string>('text', { max: 2000 }, objectId)
          if (action.submit === true) {
            await this.key('Enter')
            await this.settle()
          }
          return { data: shown === '•••' ? '•••' : action.text }
        } finally {
          await this.unhighlight()
        }
      }
      case 'select': {
        const { id } = await this.center(action.ref)
        try {
          await this.highlight(id)
          const objectId = await this.cdp.objectFor(id)
          await this.cdp.helper('select', { value: action.value }, objectId)
        } catch (e) {
          if (e instanceof StepError || e instanceof CdpDetached) throw e
          throw new StepError('invalid', 'cannot select that value')
        } finally {
          await this.unhighlight()
        }
        return {}
      }
      case 'press':
        await this.key(action.key)
        await this.settle()
        return {}
    }
  }

  private async waitFor(a: Extract<TabAction, { type: 'wait_for' }>): Promise<ActOutcome> {
    const until = Date.now() + (a.timeoutMs ?? 10_000)
    for (;;) {
      let met = false
      if (a.text !== undefined) met = await this.cdp.helper<boolean>('hasText', { text: a.text })
      else if (a.url !== undefined) met = this.pane.url().includes(a.url)
      else if (a.ref !== undefined) {
        met = await this.center(a.ref).then(
          () => true,
          (e: unknown) => {
            if (
              e instanceof StepError &&
              e.code === 'stale_ref' &&
              this.snap?.refs.has(a.ref ?? '')
            )
              return false
            throw e
          },
        )
      }
      if (met) return {}
      if (Date.now() >= until) throw new StepError('timeout', 'the page did not reach that state')
      await sleep(100)
    }
  }

  /** a JPEG with the secret fields blanked, stepped down to `maxBytes`. */
  async capture(o: CaptureOptions): Promise<Shot> {
    let landmark: string[] | undefined
    if (o.ref !== undefined) {
      this.backend(o.ref)
      landmark = this.snap ? (landmarkLines(this.snap, o.ref) ?? undefined) : undefined
    }
    const m = await this.cdp.send<{
      cssVisualViewport: { clientWidth: number; clientHeight: number }
    }>('Page.getLayoutMetrics')
    const vw = Math.max(1, m.cssVisualViewport.clientWidth)
    const vh = Math.max(1, m.cssVisualViewport.clientHeight)
    let scale = Math.min(1, o.maxWidth / vw)
    let quality = o.quality
    await this.cdp.helper('blank', { on: true })
    try {
      for (let attempt = 0; attempt < 8; attempt++) {
        const { data } = await this.cdp.send<{ data: string }>('Page.captureScreenshot', {
          format: 'jpeg',
          quality,
          clip: { x: 0, y: 0, width: vw, height: vh, scale },
        })
        const bytes = Buffer.from(data, 'base64')
        if (bytes.length <= o.maxBytes) {
          const size = jpegSize(bytes) ?? {
            width: Math.round(vw * scale),
            height: Math.round(vh * scale),
          }
          return { jpeg: data, ...size, bytes: bytes.length, ...(landmark ? { landmark } : {}) }
        }
        if (quality > 30) quality = Math.max(30, quality - 20)
        else scale *= 0.75
      }
    } finally {
      await this.cdp.helper('blank', { on: false }).catch(() => undefined)
    }
    throw new StepError('invalid', 'the screenshot does not fit maxBytes')
  }
}
