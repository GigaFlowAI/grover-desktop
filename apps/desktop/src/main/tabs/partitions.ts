import { randomUUID } from 'node:crypto'
import type { z } from 'zod'
import type { tabProfileSchema } from '../../contracts/tabs'

// which session a tab runs in. A person's own
// browser tabs have their own profile, and no tab of Grover's can open in it nor a person's in
// Grover's: the two shapes below never overlap.

type Profile = z.infer<typeof tabProfileSchema>

/** the host's own logins, kept across tabs and launches. */
export const HOST_PARTITION = 'persist:grover-tabs-me'
/** The app's own session (the web app's cookies). A tab is never in it. */
export const APP_PARTITION = 'persist:grover-app'
const EPHEMERAL_PREFIX = 'grover-tab-'

/** `default` is the host profile; `ephemeral` is in memory and its own per tab. */
export function partitionFor(profile: Profile | undefined, uuid: string = randomUUID()): string {
  return profile === 'ephemeral' ? `${EPHEMERAL_PREFIX}${uuid}` : HOST_PARTITION
}

/**
 * a view session's partition. `me` is the host profile, the person's own
 * sign-ins on this computer; `ephemeral` is one in-memory partition the session's pages share,
 * wiped when the session closes. Never the app's (`persist:grover-app`).
 */
export function viewPartitionFor(profile: 'me' | 'ephemeral', uuid: string = randomUUID()): string {
  return profile === 'me' ? HOST_PARTITION : `${EPHEMERAL_PREFIX}${uuid}`
}

/** True for the only two partition shapes a tab may use (an in-memory one has no `persist:`). */
export function isTabPartition(partition: string): boolean {
  if (partition === HOST_PARTITION) return true
  return (
    partition.startsWith(EPHEMERAL_PREFIX) &&
    /^[0-9a-f-]{8,}$/i.test(partition.slice(EPHEMERAL_PREFIX.length))
  )
}

export function assertTabPartition(partition: string): void {
  if (!isTabPartition(partition)) throw new Error(`not a tab partition: ${partition}`)
}

/** the person's own sign-ins for the browser tabs they open; Grover never opens it. */
export const BROWSER_PARTITION = 'persist:grover-browser-me'
const BROWSER_PRIVATE_PREFIX = 'grover-browser-'

/** the shared profile, or, for a Private tab, one in-memory partition of its own. */
export function browserPartitionFor(isPrivate: boolean, uuid: string = randomUUID()): string {
  return isPrivate ? `${BROWSER_PRIVATE_PREFIX}${uuid}` : BROWSER_PARTITION
}

/** true only for the two browser shapes; never a Grover tab's, the canvas's or the app's. */
export function isBrowserPartition(partition: string): boolean {
  if (partition === BROWSER_PARTITION) return true
  return (
    partition.startsWith(BROWSER_PRIVATE_PREFIX) &&
    /^[0-9a-f-]{8,}$/i.test(partition.slice(BROWSER_PRIVATE_PREFIX.length))
  )
}

export function assertBrowserPartition(partition: string): void {
  if (!isBrowserPartition(partition)) throw new Error(`not a browser partition: ${partition}`)
}

/** Grover's tabs (`TabManager`) never open in a person's browser profile. */
export function assertNotBrowserPartition(partition: string): void {
  if (isBrowserPartition(partition)) throw new Error('a work tab cannot use a browser partition')
}
