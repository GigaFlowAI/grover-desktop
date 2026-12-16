import {
  CAPABILITIES,
  capabilityOfMethod,
  capabilityOfTool,
  methodNotFound,
  type CapabilityId,
  type DeviceFailure,
  type Manifest,
} from '@grover/device-protocol'

// the device refuses too (defense in depth).
// Before the desktop runs a `tools/call`, it checks the tool's capability against its own current
// manifest: absent or off answers `method_not_found`, paused is `device_paused`, a permission not
// granted is `needs_permission`; nothing runs, and the device sends its manifest again so the
// server's copy catches up. The server's gate (`capabilityVerdict`) refuses first; this is the
// second wall, as the Messages part's core has its own (`capability-guard.ts` in its package).

export type Refusal =
  | { readonly kind: 'answer'; readonly message: Record<string, unknown> }
  | { readonly kind: 'failure'; readonly failure: DeviceFailure }

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** The capability a JSON-RPC message runs under, or null (initialize, ping, tools/list, unknown). */
export function capabilityOfMessage(message: unknown): CapabilityId | null {
  if (!isObject(message) || message['method'] !== 'tools/call') return null
  const params = isObject(message['params']) ? message['params'] : {}
  const name = typeof params['name'] === 'string' ? params['name'] : ''
  return capabilityOfTool(name) ?? capabilityOfMethod(name)
}

/** null when the message may run; else what to answer instead. */
export function guardMessage(
  manifest: Pick<Manifest, 'capabilities'>,
  message: unknown,
): Refusal | null {
  const id = capabilityOfMessage(message)
  if (!id) return null
  const state = manifest.capabilities[id]
  // A capability another process runs (`via`) is not this device's to answer.
  if (!state || !state.on || state.via !== undefined) {
    const rpcId = isObject(message) ? message['id'] : undefined
    return {
      kind: 'answer',
      message: methodNotFound(typeof rpcId === 'string' || typeof rpcId === 'number' ? rpcId : 0),
    }
  }
  if (state.paused) return { kind: 'failure', failure: { code: 'device_paused' } }
  const missing = CAPABILITIES[id].permissions.find((p) => state.permissions[p] !== 'granted')
  return missing
    ? { kind: 'failure', failure: { code: 'needs_permission', permission: missing } }
    : null
}

/** The `rpc` frame that carries a refusal back on the call's id. */
export function refusalFrame(callId: string, refused: Refusal): Record<string, unknown> {
  return refused.kind === 'answer'
    ? { type: 'rpc', callId, message: refused.message }
    : { type: 'rpc', callId, failure: refused.failure }
}
