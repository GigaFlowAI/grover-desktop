import type { CapabilityState, Manifest } from '@grover/device-protocol'
import { manifestHolder, type ManifestHolder } from '../capability-guard'

// The Messages part's manifest as its launcher builds it: the three texts capabilities,
// no `via` (the part runs them). `ready()` has every permission granted; specs change one field.

const state = (
  permissions: CapabilityState['permissions'],
  over: Partial<CapabilityState> = {},
): CapabilityState => ({ version: 1, on: true, paused: false, permissions, ...over })

export function partManifest(over: Partial<CapabilityState> = {}): Manifest {
  return {
    v: 1,
    platform: 'macos',
    osVersion: '15.2',
    appVersion: '1.4.0',
    capabilities: {
      'texts.read': state({ full_disk_access: 'granted' }, over),
      'texts.send': state({ automation_messages: 'granted' }, over),
      'texts.watch': state({ full_disk_access: 'granted' }, over),
    },
  }
}

/** A holder that already has a ready manifest, as the launcher sends one before any call. */
export function readyHolder(manifest: Manifest = partManifest()): ManifestHolder {
  const h = manifestHolder()
  h.set(manifest)
  return h
}
