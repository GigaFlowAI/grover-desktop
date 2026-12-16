import type { Socket } from 'node:net'
import { join } from 'node:path'
import { MESSAGES_PART_ID } from '@grover/device-protocol'
import type { Log } from '../../compose'

// the mirror of the Messages
// part's peer check. Before the app writes a byte on `control.sock`, the process listening there
// must be the Messages part bundled in this same app: its code must satisfy the bundled part's own
// designated requirement (read from its signature on disk) and carry the part's bundle id; a
// release app also requires an Apple-issued signature from its own team, or, with no team (the
// command-line install), the same certificate as the app's own. Anything else (a
// same-user process that bound the socket, an unsigned app, no addon) is refused before
// `pair_begin` can be answered. The checks themselves are the native addon
// `native/listener-check` (Security.framework, `LOCAL_PEERTOKEN`); this file is the policy.

/** The addon's surface (`native/listener-check/addon.c`). */
export interface ListenerNative {
  peerSatisfies(fd: number, requirement: string): boolean
  designatedRequirement(path: string): string | null
  selfSigning(): { identifier: string; team: string | null } | null
}

/** The app's bundle id (its signing identifier) and the part it ships (and the dev build's ids). */
export const PART_OF_APP: ReadonlyMap<string, string> = new Map([
  ['ai.trygrover.desktop', MESSAGES_PART_ID],
  ['ai.trygrover.desktop.dev', 'ai.trygrover.desktop.dev.messages'],
])
const RELEASE_APP = 'ai.trygrover.desktop'
const TEAM = /^[A-Z0-9]{10}$/

/** `Contents/Resources` → the nested part, `Contents/Library/LoginItems/Grover.app`. */
export const partPathFrom = (resourcesPath: string): string =>
  join(resourcesPath, '..', 'Library', 'LoginItems', 'Grover.app')

/** `Contents/Resources` → the app itself, `Grover.app`. */
export const appPathFrom = (resourcesPath: string): string => join(resourcesPath, '..', '..')

/**
 * the certificate a designated requirement pins (`certificate leaf = H"…"`, or `root` for
 * a self-signed one, where the two are the same certificate), upper case; null when it pins none.
 */
export function pinnedCertificate(requirement: string | null): string | null {
  const m = requirement
    ? /\bcertificate (?:leaf|root) = H"([0-9A-Fa-f]{40})"/.exec(requirement)
    : null
  return m?.[1] ? m[1].toUpperCase() : null
}

/**
 * The requirement the listener must satisfy, or null (refuse every listener): this app's signing
 * identity and the bundled part's designated requirement decide it, never a setting.
 * `appRequirement` is this app's own designated requirement (read from its signature on disk).
 */
export function listenerRequirement(
  self: { identifier: string; team: string | null } | null,
  partRequirement: string | null,
  appRequirement: string | null = null,
): string | null {
  if (!self || !partRequirement || /[\r\n]/.test(partRequirement)) return null
  const part = PART_OF_APP.get(self.identifier)
  if (!part) return null
  const team = self.team && TEAM.test(self.team) ? self.team : null
  if (self.team && !team) return null
  const clauses = [`identifier "${part}"`, `(${partRequirement})`]
  if (self.identifier === RELEASE_APP && team) {
    // A release app signed by Apple's Developer ID: its part must be too, from the same team.
    clauses.push('anchor apple generic', `certificate leaf[subject.OU] = "${team}"`)
  } else if (self.identifier === RELEASE_APP) {
    // a release app with no team, signed on this Mac by the command-line installer with
    // its own certificate: the part must be signed with that same certificate, read from both
    // signatures. Anything else (ad hoc, a different certificate) refuses every listener.
    const mine = pinnedCertificate(appRequirement)
    if (!mine || pinnedCertificate(partRequirement) !== mine) return null
    clauses.push(`certificate leaf = H"${mine}"`)
  } else if (team) {
    clauses.push(`certificate leaf[subject.OU] = "${team}"`)
  }
  return clauses.join(' and ')
}

/** The connected socket's descriptor (libuv's pipe handle), or null when Node doesn't show one. */
export function socketFd(sock: Socket): number | null {
  const fd = (sock as unknown as { _handle?: { fd?: unknown } | null })._handle?.fd
  return typeof fd === 'number' && Number.isInteger(fd) && fd >= 0 ? fd : null
}

/** Whether the listener at the other end of a connected control socket is the Messages part. */
export type ListenerCheck = (sock: Socket) => boolean

export function createListenerCheck(d: {
  readonly native: ListenerNative | null
  /** The bundled part, `Grover.app/Contents/Library/LoginItems/Grover.app`. */
  readonly partPath: string
  /** This app, `Grover.app` (its own certificate, when it has no team). */
  readonly appPath?: string
  readonly log: Log
}): ListenerCheck {
  let requirement: string | null = null
  const attempt = <T>(fn: () => T): T | null => {
    try {
      return fn()
    } catch {
      return null
    }
  }
  return (sock) => {
    const native = d.native
    if (!native) {
      d.log('control_listener_unchecked')
      return false
    }
    // Read once per run: the app and its part only change together, with a restart.
    requirement ??= listenerRequirement(
      attempt(() => native.selfSigning()),
      attempt(() => native.designatedRequirement(d.partPath)),
      d.appPath ? attempt(() => native.designatedRequirement(d.appPath!)) : null,
    )
    if (!requirement) {
      d.log('control_listener_unchecked')
      return false
    }
    const fd = socketFd(sock)
    if (fd === null) {
      d.log('control_listener_unchecked')
      return false
    }
    return attempt(() => native.peerSatisfies(fd, requirement!)) === true
  }
}

/** The addon from the app's Resources, or null (then every listener is refused). */
export function loadListenerNative(path: string): ListenerNative | null {
  try {
    const mod: { exports: unknown } = { exports: {} }
    process.dlopen(mod, path)
    const n = mod.exports as Partial<ListenerNative>
    return typeof n.peerSatisfies === 'function' &&
      typeof n.designatedRequirement === 'function' &&
      typeof n.selfSigning === 'function'
      ? (n as ListenerNative)
      : null
  } catch {
    return null
  }
}
