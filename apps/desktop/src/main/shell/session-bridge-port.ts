import type { Deps, PortMap } from '../compose'
import { createSessionBridge, type SessionBridge } from '../session-host/session-bridge'

// the shell's `session@1` handlers over the sessions module's ports.
// Either port may be absent (a build without LocalHost): then the bridge answers `unsupported`, or
// `listAdapters` an empty list.

function port<K extends 'sessions' | 'sessionAdapters'>(deps: Deps, key: K): PortMap[K] | null {
  try {
    return deps.ports.need(key)
  } catch {
    return null
  }
}

/** The shell's session bridge: LocalHost and the adapter lister where this computer has them. */
export function shellSessionBridge(deps: Deps): SessionBridge {
  return createSessionBridge({
    host: port(deps, 'sessions'),
    origin: deps.origin,
    adapters: port(deps, 'sessionAdapters'),
  })
}
