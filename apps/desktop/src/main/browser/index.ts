import { app, type BaseWindow } from 'electron'
import type { DesktopModule } from '../compose'
import { createAccountTabs } from './account-tabs'
import { userDataFiles } from './browser-files'
import { createBrowserStore } from './browser-store'
import { electronPersonViews } from './browser-electron'
import { createPersonTabs, type AccountTabs, type PersonPlacement } from './person-tabs'

// the module `compose.ts` lists beside
// `tabsModule`. It provides the `browser` port: the tabs a person opens, outside `TabsPort`. The
// shell binds the window and where it draws (`bindBrowserWindow`) once the main window exists.

let window: BaseWindow | null = null
let placement: PersonPlacement | null = null

/** The shell gives the person's tabs the window they are drawn in and the main view's geometry. */
export function bindBrowserWindow(w: BaseWindow | null, p: PersonPlacement | null): void {
  window = w
  placement = p
}

const lateplacement: PersonPlacement = {
  viewport: () => placement?.viewport() ?? { width: 0, height: 0 },
  zoom: () => placement?.zoom() ?? 1,
  offset: () => placement?.offset() ?? { x: 0, y: 0 },
}

export const browserModule: DesktopModule = {
  name: 'browser',
  register(deps) {
    const log = (code: string): void => deps.log(code)
    const store = createBrowserStore({ files: userDataFiles(app.getPath('userData')), log })
    // nothing is restored or answered until the page names its account (the shell binds
    // `followPageAccount` to `session.account`).
    const tabs: AccountTabs = createAccountTabs({
      tabs: createPersonTabs({
        views: electronPersonViews(() => window, log),
        placement: lateplacement,
        store,
        log,
      }),
      store,
      log,
    })
    deps.ports.provide('browser', tabs)
    return () => tabs.dispose()
  },
}

export { createPersonTabs, MAX_PERSON_TABS } from './person-tabs'
export { createAccountTabs, followPageAccount } from './account-tabs'
export type { AccountTabs, PersonTabs } from './person-tabs'
