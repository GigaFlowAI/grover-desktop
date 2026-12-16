import { app, type NativeImage, type WebContents } from 'electron'
import type { MainView } from '../compose'

// what a capability provider may do with the main view: drag a file out of it.
// The icon is kept after the first drag, so later drags start while the page's dragstart is still
// live.
export function electronMainView(wc: WebContents): MainView {
  const icons = new Map<string, NativeImage>()
  return {
    async drag(file) {
      if (wc.isDestroyed()) return false
      let icon = icons.get(file)
      if (!icon) {
        icon = await app.getFileIcon(file, { size: 'normal' })
        icons.set(file, icon)
      }
      wc.startDrag({ file, icon })
      return true
    },
  }
}
