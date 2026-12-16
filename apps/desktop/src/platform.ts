import type { Platform } from '@grover/device-protocol'

// the one platform check. This is the only
// file in `src/` that reads `process.platform` (or `os.platform()`); everything else asks here, in
// the protocol's words (`macos` | `windows` | `linux`). Mac-only code loads behind the capability
// registry's check on this value, never behind a scattered test of the OS.

const NODE_TO_PROTOCOL: Readonly<Record<string, Platform>> = {
  darwin: 'macos',
  win32: 'windows',
  linux: 'linux',
}

/** The platform this process runs on; null on one the desktop doesn't support. */
export function platformOf(node: string): Platform | null {
  return NODE_TO_PROTOCOL[node] ?? null
}

/** The platform this process runs on (throws on an unsupported one: the app does not start). */
export function currentPlatform(): Platform {
  const p = platformOf(process.platform)
  if (!p) throw new Error(`unsupported platform: ${process.platform}`)
  return p
}

/** The bridge's and the menu's words for it (`darwin` | `win32` | `linux`, as the web app reads them). */
export function nodePlatformName(p: Platform): 'darwin' | 'win32' | 'linux' {
  return p === 'macos' ? 'darwin' : p === 'windows' ? 'win32' : 'linux'
}
