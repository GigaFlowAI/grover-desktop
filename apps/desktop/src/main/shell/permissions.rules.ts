// what the main view may ask the OS for. Notifications and
// media, for the Grover origin only; everything else is denied. (Tab partitions are the tabs module's.)
// `pointerLock` too, for a game in the canvas frame. The page there has an opaque origin, but
// Electron names the asking frame by its address, which is on the Grover origin; a frame of any other
// site is still denied, and a click and Esc stay Chromium's own rules.
// `fullscreen` too, only from the main view's top frame on the Grover
// origin (the canvas's Full screen; the app's own frame and every tab stay denied).
// `display-capture` too, but only from the main view's top frame
// on the Grover origin while `screen@1` holds an arm; the display-media handler then answers with
// the armed display, once. Unarmed, it is denied like any other permission.
// `clipboard-sanitized-write` too (what a copy button's `navigator.clipboard.writeText` asks for),
// only from the main view's top frame: a canvas app's frame has an address on the Grover origin, and
// must not change the clipboard. Reading the clipboard is denied to every page.

export const MAIN_VIEW_PERMISSIONS: readonly string[] = ['notifications', 'media', 'pointerLock']

export interface PermissionAsk {
  readonly permission: string
  /** The origin of the page asking (the requesting URL). */
  readonly requestingUrl: string
  /** Whether the asking contents is the main view. */
  readonly isMainView: boolean
  /** Whether the asking frame is the main view's top frame (false when unknown). */
  readonly isMainFrame?: boolean
  /** Whether `screen@1` holds an arm now. */
  readonly displayArmed?: boolean
}

export function mainPermissionAllowed(ask: PermissionAsk, groverOrigin: string): boolean {
  if (!ask.isMainView) return false
  const topFrameOnly =
    ask.isMainFrame === true &&
    (ask.permission === 'fullscreen' ||
      ask.permission === 'clipboard-sanitized-write' ||
      (ask.permission === 'display-capture' && ask.displayArmed === true))
  if (!topFrameOnly && !MAIN_VIEW_PERMISSIONS.includes(ask.permission)) return false
  try {
    return new URL(ask.requestingUrl).origin === groverOrigin
  } catch {
    return false
  }
}
