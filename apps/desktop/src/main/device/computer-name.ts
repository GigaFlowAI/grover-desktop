import { execFile } from 'node:child_process'
import { hostname } from 'node:os'
import { deviceNameSchema, type Platform } from '@grover/device-protocol'

// the computer's own name, as the person knows it ("Dana's MacBook Pro"), so
// Grover's Connections shows it instead of a name this app made up.

/** macOS keeps the name the person sees in System Settings › General › About. */
const macName = (): Promise<string> =>
  new Promise((resolve) => {
    execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 2000 }, (err, out) =>
      resolve(err ? '' : out),
    )
  })

/**
 * The name to send: macOS's computer name, else the host name without its domain, else
 * `Grover desktop (<platform>)` (which Grover reads as "no name").
 */
export async function computerName(
  platform: Platform,
  read: { readonly mac: () => Promise<string>; readonly host: () => string } = {
    mac: macName,
    host: hostname,
  },
): Promise<string> {
  const named = platform === 'macos' ? await read.mac() : ''
  const found = named.trim() || (read.host().split('.')[0] ?? '')
  const parsed = deviceNameSchema.safeParse(found.slice(0, 80))
  return parsed.success ? parsed.data : `Grover desktop (${platform})`
}
