import { app } from 'electron'
import { compose, createPorts, type DesktopModule } from '../compose'
import { log } from './log'
import { BUILD } from './build-flavour'
import { resolveOrigin } from './origins.rules'
import { currentPlatform } from '../../platform'
import { desktopUserAgent } from '../user-agent'

// starts the app. The sandbox is on before `ready`, one
// instance holds the lock, and the modules register in list order and stop before it quits.

export async function startDesktop(modules: readonly DesktopModule[]): Promise<void> {
  app.enableSandbox()
  if (!app.requestSingleInstanceLock()) {
    log('second_instance_quit')
    app.quit()
    return
  }
  const origin = resolveOrigin(app.isPackaged, process.env, BUILD.origin)
  await app.whenReady()
  const running = await compose(
    {
      origin,
      identity: desktopUserAgent(app.getVersion(), currentPlatform()),
      log: (event, fields) => {
        const n = fields?.['n']
        log(event, typeof n === 'number' ? n : undefined)
      },
      ports: createPorts(),
    },
    modules,
  )
  app.on('window-all-closed', () => app.quit())
  // the modules stop before the app exits, so the device can tell the API it is
  // quitting; the quit goes on once they have, or after QUIT_WAIT_MS whatever happens.
  let stopping = false
  app.on('before-quit', (e) => {
    if (stopping) return
    stopping = true
    e.preventDefault()
    void Promise.race([running.stop(), wait(QUIT_WAIT_MS)])
      .catch(() => undefined)
      .finally(() => app.quit())
  })
}

/** the longest the app waits for its modules to stop before it exits. */
export const QUIT_WAIT_MS = 2000

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
