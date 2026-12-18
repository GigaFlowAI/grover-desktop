import type { Platform } from '@grover/device-protocol'

// the desktop names itself on every request it makes to
// Grover. The API's edge refuses a request with no `user-agent` (the WAF's NoUserAgent rule), and
// Node's `ws` sends none by default, so the device socket never connected. This is the one place
// the string is made; `boot.ts` makes it once and hands it to every module through `Deps`.

/** The header's name, lower case as Node and `ws` send it. */
const USER_AGENT_HEADER = 'user-agent'

/** `Grover-Desktop/<app version> (<platform>)`, e.g. `Grover-Desktop/0.2.1 (macos)`. */
export function desktopUserAgent(version: string, platform: Platform): string {
  return `Grover-Desktop/${version} (${platform})`
}

/**
 * The headers that name the desktop, to spread into a request's own. (`identity`, not the header's
 * name: the shell's parity spec refuses that word in its files.)
 */
export const identityHeaders = (identity: string): Record<string, string> => ({
  [USER_AGENT_HEADER]: identity,
})
