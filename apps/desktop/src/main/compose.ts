import type { TabsPort } from '../contracts/tabs'
import type { Capabilities, MenuEntry } from './capabilities/types'
import type { SetupDevice } from './setup/setup'
import { tabsModule } from './tabs'
import type { AccountedTabs } from './tabs/account-tabs'
import { browserModule } from './browser'
import type { AccountTabs } from './browser/person-tabs'
import { shellModule } from './shell'
import { capabilitiesModule } from './capabilities'
import { deviceModule } from './device'
import { updatesModule } from './updates/updates'
import type { UpdateBridge } from './updates/update-api'
import { ptyModule } from './pty/module'
import type { PtyBridge } from './pty/pty-bridge'
import type { ClaudeCode } from './pty/claude-code'
import type { PlanChannel } from './pty/pty-plan'

// the one place the main process is wired. `MODULES` is the
// list; each module is one line (tabs, the shell and bridge, the device channel, …) so parallel
// changes conflict on at most that line. A module is `register(deps)`: it
// publishes what others use (`deps.ports.provide`), asks for what it needs (`deps.ports.need`) and
// returns what undoes it. Modules register in list order, so a module that provides a port comes
// before the ones that need it (tabs before the shell and the device channel).

/** What one module publishes for the others. A module adds its key here when it adds its line. */
export interface PortMap {
  tabs: TabsPort
  /** the same tabs, with the page's account (the host profile follows it). */
  tabsAccount: AccountedTabs
  /** Canvas browser tabs: the tabs a person opens, outside `tabs`. */
  browser: AccountTabs
  /** the capability registry: the manifest, its changes, setup and menu items. */
  capabilities: Capabilities
  /** The shell's app menu takes the providers' items (Pause Texts, …). */
  menu: AppMenu
  /** The main view, for the drag tile. */
  mainView: MainView
  /** The device channel's state and pairing, for `setup@1`. */
  device: SetupDevice
  /** `pty@1`: this computer's PTYs, one utilityProcess each, for the shell's bridge. */
  ptys: PtyBridge
  /** `pty@1`'s launch: a grant redeemed for its plan over the device socket. */
  ptyPlans: PlanChannel
  /** Claude Code on this computer, found in setup and remembered (`setup.claude`). */
  claudeCode: ClaudeCode
  /** a newer release and how to install it, for `update@1`. */
  update: UpdateBridge
}

/** The app menu's slot for provider items (the texts items live in the app's menu). */
export interface AppMenu {
  setItems(items: readonly MenuEntry[]): void
}

/** what a provider may do with the main view. */
export interface MainView {
  /** Drags a file out of the main view; false when there is no view to drag from. */
  drag(file: string): Promise<boolean>
}

export interface Ports {
  provide<K extends keyof PortMap>(key: K, port: PortMap[K]): void
  /** The port a module registered earlier; a missing one is a wiring bug, so it throws. */
  need<K extends keyof PortMap>(key: K): PortMap[K]
}

export type Log = (
  event: string,
  fields?: Readonly<Record<string, string | number | boolean>>,
) => void

export interface Deps {
  /** The web app's origin: the only origin allowed to call the bridge. */
  readonly origin: string
  /**
   * the desktop's `user-agent`, `Grover-Desktop/<version> (<platform>)`, sent on every
   * request its main process makes to Grover (`user-agent.ts`). Named `identity` here: the shell's
   * parity spec refuses the word for the main view's own user agent, which stays Chromium's.
   */
  readonly identity: string
  readonly log: Log
  readonly ports: Ports
}

export type Stop = () => void | Promise<void>

export interface DesktopModule {
  readonly name: string
  register(deps: Deps): Stop | void | Promise<Stop | void>
}

export function createPorts(): Ports {
  const held = new Map<keyof PortMap, PortMap[keyof PortMap]>()
  return {
    provide(key, port) {
      if (held.has(key)) throw new Error(`port already provided: ${key}`)
      held.set(key, port)
    },
    need<K extends keyof PortMap>(key: K): PortMap[K] {
      const port = held.get(key)
      if (!port) throw new Error(`port not provided yet: ${key} (list its module earlier)`)
      return port as PortMap[typeof key]
    },
  }
}

// ── The list. One line per module; keep the comment lines between them. ──
export const MODULES: readonly DesktopModule[] = [
  tabsModule, // Grover's tabs (provides 'tabs')
  //
  browserModule, // a person's own browser tabs, not on TabsPort (provides 'browser')
  //
  ptyModule, // pty@1: a PTY per launch grant, one utilityProcess each (provides 'ptys', 'claudeCode')
  //
  updatesModule, // a newer release, asking before it restarts (provides 'update')
  //
  shellModule, // the window, the main view, the bridge (provides 'menu', 'mainView')
  //
  capabilitiesModule, // the capability registry (provides 'capabilities')
  //
  deviceModule, // pairing, the outbound socket, the tab tools, capture (provides 'ptyPlans')
]

/** Registers `modules` in order; the result stops them in the opposite order. */
export async function compose(
  deps: Deps,
  modules: readonly DesktopModule[] = MODULES,
): Promise<{ readonly names: readonly string[]; stop(): Promise<void> }> {
  const stops: Stop[] = []
  const names: string[] = []
  for (const m of modules) {
    if (names.includes(m.name)) throw new Error(`module listed twice: ${m.name}`)
    try {
      const stop = await m.register(deps)
      if (stop) stops.push(stop)
    } catch (e) {
      for (const stop of stops.reverse()) await stop() // undo what registered before it
      throw e
    }
    names.push(m.name)
  }
  let stopped = false
  return {
    names,
    async stop() {
      if (stopped) return
      stopped = true
      for (const stop of [...stops].reverse()) await stop()
    },
  }
}
