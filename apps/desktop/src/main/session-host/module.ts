import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { makeAdapterRegistry, makeStoreRegistry, type SessionHost } from '@grover/agent-session'
import type { DesktopModule } from '../compose'
import { adapterLister, loginShellProbe } from './adapter-list'
import { electronLauncher } from './electron-launcher'
import { LocalHost } from './local-host'
import { startLaunchSweep, type SessionSweepClient } from './session-sweep'

// the sessions module. It makes LocalHost (each
// session in its own utilityProcess), provides it to the shell's `session@1` bridge as the
// `sessions` port, runs the launch sweep, and ends every session when the app quits. The adapters
// and the workspace store are the registries' (with none registered, a start is refused until an
// adapter and a store are).

/** What the shell's bridge uses: SessionHost@1 only. */
export type SessionsPort = SessionHost

export interface SessionsModuleOptions {
  /** The API's launch-sweep route; null until the app wires it (then the sweep says so and stops). */
  readonly sweep?: (deps: Parameters<DesktopModule['register']>[0]) => SessionSweepClient | null
}

/**
 * no LocalHost session outlives the app, so at launch every session folder left under
 * `dir` (a crash, a forced quit) is removed before anything else; answers how many went.
 */
export function clearSessionFolders(dir: string): number {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const left = readdirSync(dir)
  for (const name of left) rmSync(join(dir, name), { recursive: true, force: true })
  return left.length
}

export function createSessionsModule(o: SessionsModuleOptions = {}): DesktopModule {
  return {
    name: 'sessions',
    register(deps) {
      const dir = join(app.getPath('userData'), 'agent-sessions')
      try {
        clearSessionFolders(dir)
      } catch {
        deps.log('ags_local_clear_failed')
      }
      const adapters = makeAdapterRegistry()
      const host = new LocalHost({
        adapters,
        store: makeStoreRegistry().all()[0] ?? null,
        launcher: electronLauncher(),
        dir,
        log: (event, fields) => deps.log(event, fields),
      })
      deps.ports.provide('sessions', host)
      // `session.listAdapters`, each adapter's own version print, nothing started.
      deps.ports.provide('sessionAdapters', adapterLister(adapters, loginShellProbe()))
      const sweep = startLaunchSweep({
        client: o.sweep?.(deps) ?? null,
        live: () => host.liveIds(),
        log: (event, fields) => deps.log(event, fields),
      })
      // no session outlives the app. compose stops modules in reverse order, so this
      // module's stop would start only after the device channel's close; the sessions start
      // ending at the quit itself instead, inside the shell's quit wait (QUIT_WAIT_MS).
      let stopping: Promise<void> | null = null
      app.on('before-quit', () => {
        stopping ??= host.stopAll()
      })
      return async () => {
        sweep.stop()
        await (stopping ??= host.stopAll())
      }
    },
  }
}

export const sessionsModule: DesktopModule = createSessionsModule()
