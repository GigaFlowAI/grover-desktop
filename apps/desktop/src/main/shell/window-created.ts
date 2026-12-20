import type { BaseWindow } from 'electron'

// every window this app makes is announced here as it is made. Electron's
// `browser-window-created` fires for a `BrowserWindow` only, and the desktop makes `BaseWindow`s
// (the main window, OAuth children), so `screen@1` hears new windows from here too, and can hide
// one from capture before it loads anything.

const listeners = new Set<(w: BaseWindow) => void>()

/** Announces a window just made; answers it, so a constructor can be wrapped. */
export function announceWindow<W extends BaseWindow>(w: W): W {
  for (const fn of [...listeners]) {
    try {
      fn(w)
    } catch {
      // one listener's failure never stops another, or the window
    }
  }
  return w
}

/** Hears every window announced from now on. */
export function onWindowAnnounced(fn: (w: BaseWindow) => void): () => void {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
