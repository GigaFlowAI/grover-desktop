import { release } from 'node:os'
import { join } from 'node:path'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import type { DesktopModule, Deps } from '../compose'
import { createFileLinks } from '../canvas-apps/canvas-archive'
import { createCanvasInputs } from '../canvas-apps/canvas-inputs'
import { sipsToJpeg } from '../canvas-apps/to-jpeg'
import { createFolderReader } from '../folder/folder-reader'
import { currentPlatform } from '../../platform'
import { computerName } from './computer-name'
import { createDevice, type Device } from './device'
import { safeStorageSecret } from './safe-store'
import { electronCookies } from './view/electron-cookies'

// the device channel as a module of the main process
// (listed in `compose.ts`). It needs the tabs port and the capability
// registry's port (its manifest), so it is listed after both. Electron
// is required inside `register`, so a Jest spec that imports this file never loads it.

let running: Device | null = null

/** The running device channel, for the shell's deep link (`grover://pair`) and `device.status`. */
export function currentDevice(): Device | null {
  return running
}

/** The `ptys` port when the PTY module has provided it; null without one (no folder to read). */
function ptysOf(deps: Deps): { canvasOf(session: string): string | null } | null {
  try {
    return deps.ports.need('ptys')
  } catch {
    return null
  }
}

export function createDeviceModule(
  opts: { readonly allowPlainText?: boolean } = {},
): DesktopModule {
  return {
    name: 'device',
    async register(deps) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports -- see the note above
      const { app, safeStorage, powerMonitor } = require('electron') as typeof import('electron')
      const platform = currentPlatform()
      const deviceName = await computerName(platform)
      const capabilities = deps.ports.need('capabilities')
      const dir = app.getPath('userData')
      await mkdir(dir, { recursive: true })
      const device = createDevice({
        tabs: deps.ports.need('tabs'),
        secrets: safeStorageSecret(
          safeStorage,
          { readFile, writeFile, rm },
          join(dir, 'device.bin'),
          opts,
        ),
        fetch: async (url, init) => {
          const res = await fetch(url, init)
          return { status: res.status, json: () => res.json() }
        },
        apiBase: `${deps.origin}/api/v1`,
        userAgent: deps.identity,
        version: app.getVersion(),
        platform,
        osVersion: release().slice(0, 40),
        deviceName,
        manifest: () => capabilities.manifest(),
        onManifest: (fn) => capabilities.onChange(fn),
        log: deps.log,
        cookies: electronCookies, // an ephemeral view session's cookie store
        // an agent session's folder, found at each call from the PTY module's live PTYs.
        folder: createFolderReader({
          rootOf: (session) => ptysOf(deps)?.canvasOf(session) ?? null,
          log: deps.log,
        }),
        // an ask's chat files placed in a shared session's
        // folder, each downloaded from the files bucket through its presigned link; a HEIC
        // converted with macOS's own `sips`, which only macOS has.
        inputs: createCanvasInputs({
          canvasOf: (session) => ptysOf(deps)?.canvasOf(session) ?? null,
          links: createFileLinks({
            fetch: (url, init) => fetch(url, init),
            origin: deps.origin,
            log: deps.log,
          }),
          toJpeg: platform === 'macos' ? sipsToJpeg : null,
          log: deps.log,
        }),
      })
      await device.start()
      running = device
      // `setup@1` reads the state and pairs through this (the shell looks it up per call).
      deps.ports.provide('device', {
        status: () => device.status(),
        name: deviceName,
        pair: (link) => device.pair(link),
      })
      // pty@1's launch: the PTY module redeems a grant's plan over this socket.
      deps.ports.provide('ptyPlans', device.planChannel())
      const wake = (): void => device.retryNow()
      powerMonitor.on('resume', wake)
      // The module stops only as the app quits (`boot.ts`): say so, so the API fails this
      // computer's open tabs at once instead of waiting for it to come back.
      return async () => {
        powerMonitor.off('resume', wake)
        running = null
        await device.quit()
      }
    },
  }
}

/** The shipped module: never stores a token the OS cannot really encrypt. */
export const deviceModule: DesktopModule = createDeviceModule()
