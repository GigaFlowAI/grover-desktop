import { CAPABILITIES } from '@grover/device-protocol'
import type { CapabilityProvider, ProviderContext } from '../types'

// `browser.tabs`, on every platform. The tabs are always
// ready while the app runs: no OS permission, nothing to pause (the canvas's own Pause is the
// work tab's, not the capability's). `browser.view`, Grover's view hosted in
// those same tabs, is ready the same way.

export function createProvider(_ctx: ProviderContext): Promise<CapabilityProvider> {
  return Promise.resolve({
    manifest: () => ({
      'browser.tabs': {
        version: CAPABILITIES['browser.tabs'].version,
        on: true,
        paused: false,
        permissions: {},
      },
      'browser.view': {
        version: CAPABILITIES['browser.view'].version,
        on: true,
        paused: false,
        permissions: {},
      },
    }),
    onChange: () => () => undefined,
    stop: () => Promise.resolve(),
  })
}
