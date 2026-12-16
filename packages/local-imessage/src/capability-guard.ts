import {
  CAPABILITIES,
  IMESSAGE_SEND_METHOD,
  capabilityOfMethod,
  capabilityOfTool,
  methodNotFound,
  readManifest,
  TEXTS_VENDOR,
  type CapabilityId,
  type DeviceFailure,
  type JsonValue,
  type Manifest,
} from '@grover/device-protocol'

// the device refuses too (defense in depth).
// The Messages part's launcher tells the core its current manifest (`{ kind: 'manifest' }` on the
// stdio envelope) whenever it builds one; the core answers a `tools/call` or a send whose
// capability is not ready in that manifest with the failure the manifest implies, runs nothing,
// and asks the launcher to send a fresh manifest (`resend`). With no manifest yet, nothing runs.
//
//   absent (or off) ─► method_not_found     paused ─► device_paused
//   a permission not granted ─► needs_permission { permission }      ready ─► run

/** What the core holds: the launcher's latest manifest, or null before the first one. */
export interface ManifestHolder {
  current(): Manifest | null
  set(manifest: Manifest): void
}

export function manifestHolder(): ManifestHolder {
  let held: Manifest | null = null
  return {
    current: () => held,
    set(m) {
      held = m
    },
  }
}

/**
 * The manifest a `manifest` envelope carries, read as the server reads it (tolerant, the part's own
 * vendor); null when it is not one, which leaves the held one as it was.
 */
export function manifestOf(input: unknown): Manifest | null {
  const r = readManifest(input as JsonValue, { vendor: TEXTS_VENDOR })
  return r.ok ? r.manifest : null
}

/** A refusal: either a JSON-RPC answer (method_not_found) or a device failure. Never both. */
export type Refusal =
  | { readonly answer: JsonValue; readonly resend: true }
  | { readonly failure: DeviceFailure; readonly resend: true }

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** The capability a message runs under, or null when it runs none (initialize, ping, tools/list). */
export function capabilityOfCall(kind: 'rpc' | 'send', message: unknown): CapabilityId | null {
  if (kind === 'send') return capabilityOfMethod(IMESSAGE_SEND_METHOD)
  if (!isObject(message) || message['method'] !== 'tools/call') return null
  const params = isObject(message['params']) ? message['params'] : {}
  const name = typeof params['name'] === 'string' ? params['name'] : ''
  // A name the catalog doesn't know runs nothing either: the server answers it "Unknown tool".
  return capabilityOfTool(name) ?? capabilityOfMethod(name)
}

/** null when the call may run; else what to answer instead, having run nothing. */
export function guardCall(
  manifest: Manifest | null,
  kind: 'rpc' | 'send',
  message: unknown,
): Refusal | null {
  const id = capabilityOfCall(kind, message)
  if (!id) return null
  const state = manifest?.capabilities[id]
  if (!state || !state.on) {
    const rpcId = isObject(message) ? message['id'] : undefined
    return {
      answer: methodNotFound(typeof rpcId === 'string' || typeof rpcId === 'number' ? rpcId : 0),
      resend: true,
    }
  }
  if (state.paused) return { failure: { code: 'device_paused' }, resend: true }
  const missing = CAPABILITIES[id].permissions.find((p) => state.permissions[p] !== 'granted')
  if (missing) return { failure: { code: 'needs_permission', permission: missing }, resend: true }
  return null
}
