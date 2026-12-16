// a page may open a pop-up only just
// after real input on it, and only a few at a time. No Electron import, so a spec runs it on a
// fake clock. One guard per opener view.

/** How long after a click or key press a `window.open` still counts as the person's doing. */
export const POPUP_GESTURE_MS = 1000
/** Pop-ups one opener may open in `POPUP_WINDOW_MS`. */
export const POPUP_MAX_PER_WINDOW = 3
export const POPUP_WINDOW_MS = 10_000

export interface PopupGuard {
  /** Real input (a key or a mouse button) reached the opener. */
  noteInput(): void
  /** True when the opener may open a pop-up now; each true spends the input that allowed it. */
  allow(): boolean
}

export function createPopupGuard(now: () => number = Date.now): PopupGuard {
  let lastInput = -Infinity
  const opened: number[] = []
  return {
    noteInput() {
      lastInput = now()
    },
    allow() {
      const t = now()
      if (t - lastInput > POPUP_GESTURE_MS) return false
      while (opened.length > 0 && t - (opened[0] as number) >= POPUP_WINDOW_MS) opened.shift()
      if (opened.length >= POPUP_MAX_PER_WINDOW) return false
      opened.push(t)
      lastInput = -Infinity // one gesture, one pop-up
      return true
    },
  }
}

/** Input types that count as a person acting on the page. */
export const isRealInput = (type: string): boolean =>
  type === 'keyDown' || type === 'rawKeyDown' || type === 'mouseDown'

/** A log line at most once per `everyMs`, so a flooding page cannot flood the log. */
export function rateLimited(
  log: (code: string) => void,
  everyMs = POPUP_WINDOW_MS,
  now: () => number = Date.now,
): (code: string) => void {
  let last = -Infinity
  return (code) => {
    const t = now()
    if (t - last < everyMs) return
    last = t
    log(code)
  }
}
