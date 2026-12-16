// the only file that talks Chrome DevTools
// Protocol. `webContents.debugger` of a tab view is attached once; every command goes through the
// allowlist; nothing else in the app reaches CDP and no remote debugging port is opened.

/** the methods a tab may be sent. No screencast (frames are screenshots). */
export const CDP_ALLOWED: ReadonlySet<string> = new Set([
  'Page.enable',
  'Page.navigate',
  'Page.captureScreenshot',
  'Page.getNavigationHistory',
  'Page.getFrameTree',
  'Page.getLayoutMetrics',
  'Page.createIsolatedWorld', // the shell's own world for its helpers
  'Page.setInterceptFileChooserDialog', // a view page's file chooser never opens
  'DOM.enable',
  // DOM reads (view-only: focus and scroll move nothing on the page's data)
  'DOM.getDocument',
  'DOM.describeNode',
  'DOM.getBoxModel',
  'DOM.getContentQuads',
  'DOM.resolveNode',
  'DOM.requestNode',
  'DOM.querySelector',
  'DOM.querySelectorAll',
  'DOM.getNodeForLocation',
  'DOM.getOuterHTML',
  'DOM.pushNodesByBackendIdsToFrontend',
  'DOM.scrollIntoViewIfNeeded',
  'DOM.focus',
  'Accessibility.enable',
  'Accessibility.getFullAXTree',
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.insertText',
  'Overlay.enable',
  'Overlay.highlightNode',
  'Overlay.hideHighlight',
])

/** `Runtime.*` is reachable only through `helper`, with the shell's own source. */
const RUNTIME_ONLY_HELPERS: ReadonlySet<string> = new Set([
  'Runtime.evaluate',
  'Runtime.callFunctionOn',
])

/** The shell's isolated-world helpers. `this` is the element (or the document); `arg` is JSON. */
export const HELPERS = {
  /** innerText of the page or an element; value of a field, masked when it is secret. */
  text: `function(arg){
    const el = this
    const secret = (e) => e && e.tagName === 'INPUT' && (e.type === 'password' || /(^|\\s)cc-/.test(e.autocomplete || '') || /password|card|cvc|cvv/i.test([e.name, e.id].join(' ')))
    if (el.nodeType === 9) return (el.body ? el.body.innerText : '').slice(0, arg.max)
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')
      return secret(el) ? '•••' : String(el.value)
    return String(el.innerText || el.textContent || '').slice(0, arg.max)
  }`,
  hasText: `function(arg){ return !!(document.body && document.body.innerText.includes(arg.text)) }`,
  scroll: `function(arg){
    const el = this.nodeType === 9 ? document.scrollingElement || document.documentElement : this
    const page = Math.max(100, el.clientHeight * 0.9)
    if (arg.to === 'top') el.scrollTop = 0
    else if (arg.to === 'bottom') el.scrollTop = el.scrollHeight
    else el.scrollTop += arg.to === 'down' ? page : -page
  }`,
  select: `function(arg){
    if (this.tagName !== 'SELECT') throw new Error('not a select')
    const o = [...this.options].find((x) => x.value === arg.value || x.text.trim() === arg.value)
    if (!o) throw new Error('no such option')
    this.value = o.value
    this.dispatchEvent(new Event('input', { bubbles: true }))
    this.dispatchEvent(new Event('change', { bubbles: true }))
  }`,
  /** blank the fields a screenshot must not carry, then put them back. */
  blank: `function(arg){
    const id = '__grover_blank'
    const old = document.getElementById(id)
    if (old) old.remove()
    if (!arg.on) return
    const s = document.createElement('style')
    s.id = id
    s.textContent = 'input[type=password],input[autocomplete*=cc-]{color:transparent!important;background:#888!important;text-shadow:none!important;caret-color:transparent!important}'
    document.documentElement.appendChild(s)
  }`,
} as const
export type HelperName = keyof typeof HELPERS

/** What `webContents.debugger` offers (Electron's, or a fake). */
export interface DebuggerLike {
  attach(protocolVersion?: string): void
  detach(): void
  isAttached(): boolean
  sendCommand(method: string, params?: object): Promise<unknown>
  on(event: 'detach', listener: (e: unknown, reason: string) => void): unknown
}

/** A method outside the allowlist, or `Runtime.*` outside `helper`. Maps to `invalid`. */
export class CdpRefused extends Error {
  constructor(readonly method: string) {
    super(`CDP method not allowed: ${method}`)
  }
}
/** the agent's attach is gone (DevTools replaced it, or the view is). */
export class CdpDetached extends Error {
  constructor(readonly reason: string) {
    super(`debugger detached: ${reason}`)
  }
}

export const isAllowed = (method: string): boolean => CDP_ALLOWED.has(method)

export class Cdp {
  private attachedOnce = false
  private detachedReason: string | null = null
  private world: number | null = null
  private readonly onDetached: Set<(reason: string) => void> = new Set()

  constructor(private readonly dbg: DebuggerLike) {
    dbg.on('detach', (_e, reason) => this.markDetached(reason))
  }

  /** one attach, protocol 1.3. A second call, or an attach DevTools already holds, throws. */
  attach(): void {
    if (this.attachedOnce) throw new Error('the debugger is attached once per tab')
    this.attachedOnce = true
    if (this.dbg.isAttached()) throw new CdpDetached('already attached')
    try {
      this.dbg.attach('1.3')
    } catch (e) {
      throw new CdpDetached(`attach refused: ${String(e)}`)
    }
  }

  get detached(): string | null {
    return this.detachedReason
  }

  /** Listener for the detach (DevTools opened, or the view closed). */
  onDetach(listener: (reason: string) => void): void {
    this.onDetached.add(listener)
  }

  /** Close our side. A detach we asked for is not a failure. */
  release(): void {
    this.onDetached.clear()
    if (this.detachedReason === null) {
      this.detachedReason = 'released'
      try {
        if (this.dbg.isAttached()) this.dbg.detach()
      } catch {
        // the view is already gone
      }
    }
  }

  async send<T = Record<string, unknown>>(method: string, params?: object): Promise<T> {
    if (RUNTIME_ONLY_HELPERS.has(method) || !isAllowed(method)) throw new CdpRefused(method)
    return this.raw<T>(method, params)
  }

  /** Runs one of `HELPERS` in the shell's isolated world, on `objectId` or on the document. */
  async helper<T = unknown>(name: HelperName, arg: object, objectId?: string): Promise<T> {
    const source = HELPERS[name]
    const run = async (): Promise<T> => {
      const contextId = await this.isolatedWorld()
      const r =
        objectId === undefined
          ? await this.raw<RemoteResult>('Runtime.evaluate', {
              expression: `(${source}).call(document, ${JSON.stringify(arg)})`,
              contextId,
              returnByValue: true,
            })
          : await this.raw<RemoteResult>('Runtime.callFunctionOn', {
              functionDeclaration: source,
              objectId,
              arguments: [{ value: arg }],
              returnByValue: true,
            })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'helper')
      return r.result?.value as T
    }
    try {
      return await run()
    } catch (e) {
      if (!/context/i.test(String(e)) || objectId !== undefined) throw e
      this.world = null // a navigation replaced the page's contexts: make a new world, once
      return run()
    }
  }

  /** The id of a node in the shell's world, for `helper(..., objectId)`. */
  async objectFor(backendNodeId: number): Promise<string> {
    const contextId = await this.isolatedWorld()
    const r = await this.send<{ object?: { objectId?: string } }>('DOM.resolveNode', {
      backendNodeId,
      executionContextId: contextId,
    })
    if (!r.object?.objectId) throw new Error('node is gone')
    return r.object.objectId
  }

  /** The world is per document: a navigation makes a new one. */
  resetWorld(): void {
    this.world = null
  }

  private async isolatedWorld(): Promise<number> {
    if (this.world !== null) return this.world
    const tree = await this.raw<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree')
    const w = await this.raw<{ executionContextId: number }>('Page.createIsolatedWorld', {
      frameId: tree.frameTree.frame.id,
      worldName: 'grover-shell',
    })
    this.world = w.executionContextId
    return this.world
  }

  private async raw<T>(method: string, params?: object): Promise<T> {
    if (this.detachedReason !== null) throw new CdpDetached(this.detachedReason)
    try {
      return (await this.dbg.sendCommand(method, params)) as T
    } catch (e) {
      if (this.detachedReason !== null) throw new CdpDetached(this.detachedReason)
      throw e
    }
  }

  private markDetached(reason: string): void {
    if (this.detachedReason !== null) return
    this.detachedReason = reason
    for (const l of [...this.onDetached]) l(reason)
  }
}

interface RemoteResult {
  result?: { value?: unknown }
  exceptionDetails?: { exception?: { description?: string } }
}
