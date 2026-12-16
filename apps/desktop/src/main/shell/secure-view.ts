import { WebContentsView } from 'electron'
import { baselinePrefs, type ViewOptions } from './secure-view.rules'

// the one place a view is built. The tab views call it
// too, so no renderer exists without the baseline. A view denies `window.open` and `<webview>`
// until its owner says otherwise.

export function secureView(o: ViewOptions): WebContentsView {
  const view = new WebContentsView({ webPreferences: baselinePrefs(o) })
  view.webContents.on('will-attach-webview', (e) => e.preventDefault())
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  return view
}
