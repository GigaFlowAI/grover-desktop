import {
  CAPABILITIES,
  TEXTS_VENDOR,
  capabilitiesRunBy,
  type CapabilityId,
  type CapabilityState,
  type MessagesStatus,
  type Permission,
  type PermissionState,
} from '@grover/device-protocol'

// the host's manifest lists every capability this Mac has.
// For the ones the Messages part runs it adds `via: 'imessage'` and fills `on`, `paused` and
// `permissions` from the part's `status` (control socket), so the server knows texts exist on this
// Mac before they are turned on. The ids and their permissions come from the catalog, never from a
// list here. No status (the part isn't running, or texts are off): every permission `unknown`.

export function textsEntries(
  on: boolean,
  status: MessagesStatus | null,
): Partial<Record<CapabilityId, CapabilityState>> {
  const out: Partial<Record<CapabilityId, CapabilityState>> = {}
  for (const id of capabilitiesRunBy(TEXTS_VENDOR)) {
    const permissions: Partial<Record<Permission, PermissionState>> = {}
    for (const p of CAPABILITIES[id].permissions) {
      const known = status?.permissions as Partial<Record<Permission, PermissionState>> | undefined
      permissions[p] = known?.[p] ?? 'unknown'
    }
    out[id] = {
      version: CAPABILITIES[id].version,
      on,
      paused: on && (status?.paused ?? false),
      permissions,
      via: TEXTS_VENDOR,
    }
  }
  return out
}
