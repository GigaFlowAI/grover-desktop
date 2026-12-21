import { z } from 'zod'

// the protocol's version and its negotiation. `hello`
// says the device's `MAJOR.MINOR`; `welcome` answers with the version both use. A minor only adds
// (a frame type, a field a receiver may ignore); a new major needs a decision record and keeps
// the old one served for at least 90 days.

/** The version this build speaks. */
export const PROTOCOL = '1.6'
export const PROTOCOL_MAJOR = 1

export const protocolSchema = z
  .string()
  .max(9)
  .regex(/^\d{1,4}\.\d{1,4}$/)

/**
 * The features (frame types) each minor of this major adds, by minor. A side sends a frame type
 * only when the negotiated version has it. 1.2's `frames` is a tab's frames inside `rpc`: the
 * server's `grover/frames` ask and the device's `notifications/grover/frame`.
 * 1.3's `view` is the `browser.view` capability's held methods: no new frame type.
 * 1.4's `agent_session.heartbeat` is the desktop's beat for each live agent session.
 * 1.4's `pty.plan` is a local agent session's launch: the device redeems a launch grant and the
 * server answers with the plan it spawns.
 * 1.5's `folder` is the `folder.read` capability's held methods: no new frame type.
 * 1.6's `inputs` is the `canvas.inputs` capability's held method: no new
 * frame type.
 */
export const PROTOCOL_FEATURES: readonly (readonly string[])[] = [
  /* 1.0 */ ['hello', 'welcome', 'manifest', 'changed', 'rpc'],
  /* 1.1 */ ['quitting'],
  /* 1.2 */ ['frames'],
  /* 1.3 */ ['view'],
  /* 1.4 */ ['agent_session.heartbeat', 'pty.plan'],
  /* 1.5 */ ['folder'],
  /* 1.6 */ ['inputs'],
]

export interface ProtocolVersion {
  readonly major: number
  readonly minor: number
}

/** `MAJOR.MINOR` read, or null for anything else. */
export function parseProtocol(v: string): ProtocolVersion | null {
  if (!protocolSchema.safeParse(v).success) return null
  const [major, minor] = v.split('.').map(Number)
  return major === undefined || minor === undefined ? null : { major, minor }
}

/** The features of a version of this major that this build knows (a newer minor: what it knows). */
export function featuresOf(protocol: string): string[] {
  const v = parseProtocol(protocol)
  if (!v || v.major !== PROTOCOL_MAJOR) return []
  return PROTOCOL_FEATURES.slice(0, v.minor + 1).flat()
}

export type Negotiation =
  | { readonly ok: true; readonly protocol: string; readonly features: readonly string[] }
  | { readonly ok: false; readonly why: 'unreadable' | 'unsupported_major' }

/**
 * the version two sides use: the same major, the lower minor, and only the features both
 * know. Either side runs this on the other's version; neither ever needs the other to upgrade
 * inside a major.
 */
export function negotiate(mine: string, theirs: string): Negotiation {
  const a = parseProtocol(mine)
  const b = parseProtocol(theirs)
  if (!a || !b) return { ok: false, why: 'unreadable' }
  if (a.major !== b.major || a.major !== PROTOCOL_MAJOR)
    return { ok: false, why: 'unsupported_major' }
  const protocol = `${a.major}.${Math.min(a.minor, b.minor)}`
  return { ok: true, protocol, features: featuresOf(protocol) }
}
