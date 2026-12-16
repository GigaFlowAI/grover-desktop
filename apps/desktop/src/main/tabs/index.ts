import { app, type BaseWindow } from 'electron'
import type { Rect } from '../../contracts/bridge'
import type { DesktopModule } from '../compose'
import { userDataAccountFile } from './account-file'
import { createAccountedTabs } from './account-tabs'
import { electronPanes, windowHost, wipeHostProfile } from './electron'
import { TabManager } from './manager'
import type { Pane, TabHost } from './types'

// the module `compose.ts` lists. It provides the
// `tabs` port. The window is the shell's: it calls `bindTabWindow(window)` once the main window
// exists, and a tab made before that is placed when the window arrives.

let host: TabHost | null = null
/** Every pane the manager has handed over and where it is (a rect when shown), for a late window. */
const known = new Map<Pane, Rect | null>()

/** The shell gives the tabs the window they are drawn in; tabs made before get it too. */
export function bindTabWindow(window: BaseWindow | null): void {
  host = window ? windowHost(window) : null
  for (const [pane, rect] of known) {
    if (rect) host?.place(pane, rect)
    else host?.remove(pane)
  }
}

const lateHost: TabHost = {
  place(pane: Pane, rect: Rect) {
    known.set(pane, rect)
    host?.place(pane, rect)
  },
  remove(pane: Pane) {
    known.set(pane, null)
    host?.remove(pane)
  },
  release(pane: Pane) {
    known.delete(pane)
    host?.release(pane)
  },
}

export const tabsModule: DesktopModule = {
  name: 'tabs',
  register(deps) {
    const manager = new TabManager({ panes: electronPanes, host: lateHost, log: deps.log })
    // the host profile follows the account the page names (the shell binds
    // `followWorkAccount` to `session.account`); a tab opens in it only after its wipe.
    const accounted = createAccountedTabs({
      tabs: manager,
      file: userDataAccountFile(app.getPath('userData')),
      wipe: wipeHostProfile,
      log: deps.log,
    })
    deps.ports.provide('tabs', accounted)
    deps.ports.provide('tabsAccount', accounted)
    return () => manager.disposeAll()
  },
}

export { TabManager } from './manager'
export { followWorkAccount } from './account-tabs'
export type { AccountedTabs } from './account-tabs'
