import type { WebPreferences } from 'electron'

// the preferences every renderer gets. `secureView()`
// (secure-view.ts) is the only place a view is made, and it calls this.

/** the main view's partition, never the default session. */
export const MAIN_PARTITION = 'persist:grover-app'

export interface ViewOptions {
  readonly partition: string
  /** Absolute path of a preload; the OAuth child and the tab views have none. */
  readonly preload?: string
  readonly additionalArguments?: readonly string[]
  /**
   * false for a view whose page must not take the keyboard when it loads or reloads itself
   * (the group canvas). Electron's default gives it, whatever the person is typing in.
   */
  readonly focusOnNavigation?: false
}

export function baselinePrefs(o: ViewOptions): WebPreferences {
  return {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: false,
    nodeIntegrationInWorker: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    partition: o.partition,
    ...(o.preload ? { preload: o.preload } : {}),
    ...(o.additionalArguments ? { additionalArguments: [...o.additionalArguments] } : {}),
    ...(o.focusOnNavigation === false ? { focusOnNavigation: false } : {}),
  }
}
