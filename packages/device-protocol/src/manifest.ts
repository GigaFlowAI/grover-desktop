import { z } from 'zod'
import { CAPABILITIES, CAPABILITY_IDS, isCapabilityId, type CapabilityId } from './capabilities'
import type { JsonValue } from './json'
import {
  PERMISSION_STATES,
  PERMISSIONS,
  PLATFORMS,
  SEMVER,
  VENDOR_KEY,
  type Permission,
  type PermissionState,
} from './os'

// the capability manifest, `manifest@1`. Each
// device says what it can do here, on `hello` and in a whole `manifest` frame on any change. A
// key is present only when this platform supports the capability: there is no "unsupported"
// value. It carries no content, name, handle or token: versions, booleans and permission states.

export const MANIFEST_VERSION = 1

/** An OS version as the OS reports it (`15.2`, `10.0.22631`, `6.8.0-45-generic`): no free text. */
export const osVersionSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[\w.+\-() ]+$/)
const capabilityVersion = z.number().int().min(1).max(10_000)

/** One capability's state on this device. `via` names the child device's vendor that runs it. */
export const capabilityStateSchema = z.strictObject({
  version: capabilityVersion,
  on: z.boolean(),
  paused: z.boolean(),
  permissions: z.partialRecord(z.enum(PERMISSIONS), z.enum(PERMISSION_STATES)),
  via: z.string().regex(VENDOR_KEY).exactOptional(),
})
export type CapabilityState = z.infer<typeof capabilityStateSchema>

/**
 * the manifest a device sends (strict). Besides the shape, a device never lists a
 * capability its platform doesn't support, nor a permission the catalog doesn't name for it.
 */
export const manifestSchema = z
  .strictObject({
    v: z.literal(MANIFEST_VERSION),
    platform: z.enum(PLATFORMS),
    osVersion: osVersionSchema,
    appVersion: z.string().regex(SEMVER),
    capabilities: z.partialRecord(z.enum(CAPABILITY_IDS), capabilityStateSchema),
  })
  .superRefine((m, ctx) => {
    for (const [id, state] of Object.entries(m.capabilities)) {
      const entry = CAPABILITIES[id as CapabilityId]
      if (!entry.platforms.includes(m.platform))
        ctx.addIssue({
          code: 'custom',
          path: ['capabilities', id],
          message: 'not on this platform',
        })
      for (const p of Object.keys(state?.permissions ?? {}))
        if (!entry.permissions.includes(p as Permission))
          ctx.addIssue({
            code: 'custom',
            path: ['capabilities', id, 'permissions', p],
            message: 'a permission the catalog does not name for it',
          })
    }
  })
export type Manifest = z.infer<typeof manifestSchema>

/** Who sent a manifest, as the receiver knows it (from the device's token, never the frame). */
export interface ManifestSender {
  /** The vendor key of the sending device. */
  readonly vendor: string
  /** The vendors whose capabilities this device may report `via` a child (its entry's hosted vendors). */
  readonly hosts?: readonly string[]
}

/** Why a manifest key was dropped on receipt. Logged as `capability_ignored`; never a close. */
export type IgnoredWhy = 'unknown_id' | 'off_platform' | 'not_sender' | 'unreadable'
export interface IgnoredCapability {
  readonly id: string
  readonly why: IgnoredWhy
}

export type ManifestRead =
  | {
      readonly ok: true
      readonly manifest: Manifest
      readonly ignored: readonly IgnoredCapability[]
    }
  | { readonly ok: false }

/** The most capability keys a manifest may carry; more is not a manifest. */
export const MANIFEST_KEYS_MAX = 64

// Tolerant receive: unknown fields are stripped (z.object), unknown keys are read one by one.
// A newer `v` is read as far as this build knows it (its extra fields stripped) and kept as `v: 1`:
// a manifest version only adds fields, like a protocol minor.
const receivedManifestSchema = z.object({
  v: z.number().int().min(1),
  platform: z.enum(PLATFORMS),
  osVersion: osVersionSchema,
  appVersion: z.string().regex(SEMVER),
  capabilities: z.record(z.string(), z.json()),
})
const receivedStateSchema = z.object({
  version: capabilityVersion,
  on: z.boolean(),
  paused: z.boolean(),
  permissions: z.record(z.string().max(60), z.json()).default({}),
  via: z.string().regex(VENDOR_KEY).optional(),
})

const isState = (v: JsonValue): v is PermissionState =>
  typeof v === 'string' && (PERMISSION_STATES as readonly string[]).includes(v)

/**
 * a received manifest, read tolerantly. Unknown fields are stripped; a key is dropped
 * (and named in `ignored`) when the catalog doesn't know it, the catalog doesn't list the
 * manifest's platform for it, or the sender may not report it: a key without `via` must be run by
 * the sender's own vendor, and a key with `via` must be run by that vendor and come from a host
 * of it. Each kept capability carries exactly the catalog's permissions for it; one the device
 * didn't report, or reported with a value this build doesn't know, is `unknown`.
 */
export function readManifest(input: JsonValue, sender: ManifestSender): ManifestRead {
  try {
    return readManifestOrThrow(input, sender)
  } catch {
    // A pathologically nested value can exhaust the stack inside zod: not a manifest.
    return { ok: false }
  }
}

/** The longest unknown id named in `ignored`; a longer one is cut there. */
const IGNORED_ID_MAX = 80

function readManifestOrThrow(input: JsonValue, sender: ManifestSender): ManifestRead {
  const parsed = receivedManifestSchema.safeParse(input)
  if (!parsed.success) return { ok: false }
  const m = parsed.data
  if (Object.keys(m.capabilities).length > MANIFEST_KEYS_MAX) return { ok: false }
  const ignored: IgnoredCapability[] = []
  const capabilities: Partial<Record<CapabilityId, CapabilityState>> = {}
  for (const [id, raw] of Object.entries(m.capabilities)) {
    if (!isCapabilityId(id)) {
      ignored.push({ id: id.slice(0, IGNORED_ID_MAX), why: 'unknown_id' })
      continue
    }
    const entry = CAPABILITIES[id]
    if (!entry.platforms.includes(m.platform)) {
      ignored.push({ id, why: 'off_platform' })
      continue
    }
    const state = receivedStateSchema.safeParse(raw)
    if (!state.success) {
      ignored.push({ id, why: 'unreadable' })
      continue
    }
    const s = state.data
    const mayReport =
      s.via === undefined
        ? entry.vendor === sender.vendor
        : s.via === entry.vendor && (sender.hosts ?? []).includes(s.via)
    if (!mayReport) {
      ignored.push({ id, why: 'not_sender' })
      continue
    }
    const permissions: Partial<Record<Permission, PermissionState>> = {}
    for (const p of entry.permissions) {
      const v = s.permissions[p]
      permissions[p] = v !== undefined && isState(v) ? v : 'unknown'
    }
    capabilities[id] = {
      version: s.version,
      on: s.on,
      paused: s.paused,
      permissions,
      ...(s.via !== undefined ? { via: s.via } : {}),
    }
  }
  return {
    ok: true,
    manifest: {
      v: MANIFEST_VERSION,
      platform: m.platform,
      osVersion: m.osVersion,
      appVersion: m.appVersion,
      capabilities,
    },
    ignored,
  }
}

/**
 * whether a tool belongs to a capability the manifest lists. A device asked for any other
 * tool answers `method_not_found` (whether the capability is ready is the device guard's).
 */
export function toolIsListed(manifest: Pick<Manifest, 'capabilities'>, tool: string): boolean {
  return CAPABILITY_IDS.some(
    (id) => manifest.capabilities[id] !== undefined && CAPABILITIES[id].tools.includes(tool),
  )
}
