// what the main view may ask the OS for. Notifications and
// media, for the Grover origin only; everything else is denied. (Tab partitions are the tabs module's.)

export const MAIN_VIEW_PERMISSIONS: readonly string[] = ['notifications', 'media']

export interface PermissionAsk {
  readonly permission: string
  /** The origin of the page asking (the requesting URL). */
  readonly requestingUrl: string
  /** Whether the asking contents is the main view. */
  readonly isMainView: boolean
}

export function mainPermissionAllowed(ask: PermissionAsk, groverOrigin: string): boolean {
  if (!ask.isMainView || !MAIN_VIEW_PERMISSIONS.includes(ask.permission)) return false
  try {
    return new URL(ask.requestingUrl).origin === groverOrigin
  } catch {
    return false
  }
}
