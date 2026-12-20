import { CAPABILITIES } from '@grover/device-protocol'
import type { CapabilityProvider, ProviderContext } from '../types'

// `folder.read`, on every platform the desktop runs
// agent sessions on. Always ready while the app runs: no OS permission (the folders are the app's
// own), nothing to pause. Whether a session's folder may be read is the server's (its host shared
// it); a session with no live PTY here answers `no_folder`.

export function createProvider(_ctx: ProviderContext): Promise<CapabilityProvider> {
  return Promise.resolve({
    manifest: () => ({
      'folder.read': {
        version: CAPABILITIES['folder.read'].version,
        on: true,
        paused: false,
        permissions: {},
      },
    }),
    onChange: () => () => undefined,
    stop: () => Promise.resolve(),
  })
}
