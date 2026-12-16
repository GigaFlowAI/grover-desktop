import { release } from 'node:os'
import type { DesktopModule } from '../compose'
import { currentDevice } from '../device'
import { currentPlatform } from '../../platform'
import { startCapabilities } from './registry'

// the capability registry as a module of the main process.
// It provides the `capabilities` port (the manifest, its changes, `setup@1` methods, menu items)
// to the device channel, which is listed after it, and hands its menu items to the shell's menu.
// The one platform check (`platform.ts`) decides which providers load.

export function createCapabilitiesModule(): DesktopModule {
  return {
    name: 'capabilities',
    async register(deps) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- loaded at run time only
      const { app, shell } = require('electron') as typeof import('electron')
      const view = deps.ports.need('mainView') // the shell is listed before this module
      const caps = await startCapabilities(
        {
          platform: currentPlatform(),
          appVersion: app.getVersion(),
          log: deps.log,
          host: () => currentDevice(),
          drag: (file) => view.drag(file),
          // a fixed System Settings pane; any other URL is refused here.
          openSystemSettings: (url) =>
            url.startsWith('x-apple.systempreferences:')
              ? shell.openExternal(url)
              : Promise.reject(new Error('not a System Settings pane')),
        },
        { osVersion: release() },
      )
      deps.ports.provide('capabilities', caps)
      const menu = deps.ports.need('menu')
      const showMenu = (): void => menu.setItems(caps.menu())
      showMenu()
      const off = caps.onChange(showMenu)
      return async () => {
        off()
        await caps.stop()
      }
    },
  }
}

export const capabilitiesModule: DesktopModule = createCapabilitiesModule()
