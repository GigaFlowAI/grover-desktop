import { BaseWindow, type WebContents, type WebContentsView } from 'electron'
import type { Log } from './log'
import { openExternal } from './navigation'
import { popupVerdict, windowOpenVerdict, type TrustedOrigins } from './origins.rules'
import { MAIN_PARTITION } from './secure-view.rules'
import { secureView } from './secure-view'
import { announceWindow } from './window-created'

// `window.open` from the main view. An OAuth origin opens a
// child window (same partition so the session lands in the app, no preload, sandboxed); any other
// `https:` or `mailto:` URL opens in the system browser; the rest is dropped. When the child lands
// back on a Grover origin, that URL loads in the main view and the child closes.

export function attachPopups(
  main: WebContents,
  parent: BaseWindow,
  t: TrustedOrigins,
  log: Log,
): () => void {
  const children = new Set<BaseWindow>()

  const openChild = (url: string): void => {
    const child = announceWindow(
      new BaseWindow({ parent, width: 520, height: 720, title: 'Sign in' }),
    )
    const view: WebContentsView = secureView({ partition: MAIN_PARTITION }) // no preload
    child.contentView.addChildView(view)
    const fit = (): void => {
      const b = child.getContentBounds()
      view.setBounds({ x: 0, y: 0, width: b.width, height: b.height })
    }
    fit()
    child.on('resize', fit)
    children.add(child)
    const wc = view.webContents
    const landed = (e: { url: string; preventDefault(): void }): void => {
      const verdict = popupVerdict(e.url, t)
      if (verdict === 'allow') return
      e.preventDefault()
      if (verdict === 'hand-back') {
        log('oauth_handback')
        if (!main.isDestroyed()) void main.loadURL(e.url)
        if (!child.isDestroyed()) child.close()
      } else {
        log('oauth_blocked')
      }
    }
    wc.on('will-navigate', landed)
    wc.on('will-redirect', landed)
    child.on('closed', () => {
      children.delete(child)
      if (!wc.isDestroyed()) wc.close()
    })
    void wc.loadURL(url).catch(() => log('oauth_load_failed'))
  }

  main.setWindowOpenHandler(({ url }) => {
    const verdict = windowOpenVerdict(url, t)
    log(`popup_${verdict}`)
    if (verdict === 'oauth') openChild(url)
    else if (verdict === 'external') openExternal(url, log)
    return { action: 'deny' }
  })

  return () => children.forEach((c) => !c.isDestroyed() && c.close())
}
