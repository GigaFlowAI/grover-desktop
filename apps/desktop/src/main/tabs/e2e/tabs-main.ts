import { app, BaseWindow } from 'electron'
import type { TabEvent } from '../../../contracts/tabs'
import { electronPanes, windowHost } from '../electron'
import { TabManager } from '../manager'

// the bare main process of `tabs.e2e.ts`: a window, the
// real TabManager, no bridge and no device socket. The spec drives `globalThis.__tabs`.
declare global {
  // eslint-disable-next-line no-var -- a global declaration
  var __tabs: TabManager
  // eslint-disable-next-line no-var -- a global declaration
  var __events: TabEvent[]
}

const dir = process.env['GROVER_TEST_DIR'] ?? ''
if (dir) app.setPath('userData', `${dir}/user-data`)

void app.whenReady().then(() => {
  const win = new BaseWindow({ width: 1000, height: 700, title: 'Grover tabs' })
  globalThis.__events = []
  globalThis.__tabs = new TabManager({
    panes: electronPanes,
    host: windowHost(win),
    ...(dir ? { downloadsRoot: `${dir}/Downloads/Grover` } : {}),
  })
  globalThis.__tabs.events((e) => globalThis.__events.push(e))
})
app.on('window-all-closed', () => app.quit())
