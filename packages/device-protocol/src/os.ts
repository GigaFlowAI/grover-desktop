import { z } from 'zod'

// the words the manifest and the catalog share. The
// only place a platform name is defined; server and web code decide nothing from one.

/** Where a device runs. */
export const PLATFORMS = ['macos', 'windows', 'linux'] as const
export type Platform = (typeof PLATFORMS)[number]

/**
 * The OS permissions a capability may need. `contacts` is kept only so older frames still parse
 * (names come with Full Disk Access); no capability in the catalog names it.
 */
export const PERMISSIONS = ['full_disk_access', 'automation_messages', 'contacts'] as const
export type Permission = (typeof PERMISSIONS)[number]

/** A permission's state. `unknown` (the prompt has never shown) counts as not granted. */
export const PERMISSION_STATES = ['granted', 'missing', 'unknown'] as const
export type PermissionState = (typeof PERMISSION_STATES)[number]

/** A vendor key (`grover-desktop`, `imessage`): the device kind a capability runs on. */
export const VENDOR_KEY = /^(?=.{2,24}$)[a-z][a-z0-9]*(-[a-z0-9]+)*$/

/** An app or helper version, `x.y.z`. */
export const SEMVER = /^\d+\.\d+\.\d+$/

/** A device's own name, as pairing and `hello` send it. */
export const deviceNameSchema = z.string().trim().min(1).max(80)
