import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { DesktopModule, Deps } from '../compose'
import { BUILD } from '../shell/build-flavour'
import { allowedBinaries, createAllowList, loginPath, type PtyAllowList } from './pty-allow-list'
import { createPtyBridge, type PtyBridge } from './pty-bridge'
import { createPtyFolders } from './pty-folders'
import { clearOrphanLeftovers, ptyLeftovers } from './pty-leftovers'
import { electronPtyLauncher } from './pty-launcher'
import { createPlanRedeemer, type PlanChannel } from './pty-plan'
import { openPty, type PtyLauncher } from './pty-process'

// The `pty` module: `pty@1`'s PTYs, each in its own utilityProcess, provided to the shell's bridge
// as the `ptys` port. A grant is redeemed over the device socket (the device module's `ptyPlans`
// port, registered later, so it is looked up at each spawn). At launch it deletes every session
// folder a crash or a forced quit left, with what each agent left outside it; no PTY outlives the
// app.

export interface PtyModuleOptions {
  /** How each PTY's process starts. Default: an Electron utilityProcess. */
  readonly launcher?: PtyLauncher
  /** Which binaries run, and where. Default: the build's allow-list over the login PATH. */
  readonly allowList?: PtyAllowList
}

/** The `ptyPlans` port when the device module has provided it; null before (or without) it. */
const planChannel = (deps: Deps): PlanChannel | null => {
  try {
    return deps.ports.need('ptyPlans')
  } catch {
    return null
  }
}

export function createPtyModule(o: PtyModuleOptions = {}): DesktopModule {
  return {
    name: 'pty',
    register(deps) {
      const dir = join(app.getPath('userData'), 'agent-ptys')
      const folders = createPtyFolders(dir)
      const leftLog = (event: string): void => deps.log(event)
      try {
        // No PTY is live yet: every folder here is a leftover, and so is what its agent left.
        const left = existsSync(dir) ? readdirSync(dir) : []
        try {
          clearOrphanLeftovers(dir, left, process.env, leftLog)
        } finally {
          folders.sweep(new Set())
        }
      } catch {
        deps.log('pty_sweep_failed')
      }
      const launcher = o.launcher ?? electronPtyLauncher()
      const ptys: PtyBridge = createPtyBridge({
        allowList:
          o.allowList ??
          createAllowList({
            // The test shell only in a dev build (and the specs, which pass their own list).
            names: allowedBinaries({ testShell: BUILD.flavour.name === 'dev' }),
            login: loginPath(),
          }),
        redeem: createPlanRedeemer({ channel: () => planChannel(deps) }),
        folders,
        start: (open) => openPty(launcher.launch(), open),
        leftovers: ptyLeftovers(leftLog),
        log: (event, fields) => deps.log(event, fields),
      })
      deps.ports.provide('ptys', ptys)
      // No PTY outlives the app. compose stops modules in reverse order, so this module's stop
      // would start only after the device channel's close; the PTYs start ending at the quit
      // itself instead, inside the shell's quit wait.
      // One kill at a time; a quit that was cancelled and comes again kills again (PTYs started
      // in between included).
      let stopping: Promise<void> | null = null
      const stop = (): Promise<void> =>
        (stopping ??= ptys.killAll().finally(() => {
          stopping = null
        }))
      app.on('before-quit', () => void stop())
      return () => stop()
    },
  }
}

export const ptyModule: DesktopModule = createPtyModule()
