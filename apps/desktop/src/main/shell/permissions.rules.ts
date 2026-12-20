// what the main view may ask the OS for. Notifications and
// media, for the Grover origin only; everything else is denied. (Tab partitions are the tabs module's.)
// `display-capture` too, but only from the main view's top frame
// on the Grover origin while `screen@1` holds an arm; the display-media handler then answers with
// the armed display, once. Unarmed, it is denied like any other permission.

export const MAIN_VIEW_PERMISSIONS: readonly string[] = ['notifications', 'media']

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
  const display =
    ask.permission === 'display-capture' && ask.displayArmed === true && ask.isMainFrame === true
  if (!display && !MAIN_VIEW_PERMISSIONS.includes(ask.permission)) return false
  try {
    return new URL(ask.requestingUrl).origin === groverOrigin
  } catch {
    return false
  }
}
