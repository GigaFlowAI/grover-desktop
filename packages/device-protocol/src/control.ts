import { z } from 'zod'
import { PERMISSION_STATES, SEMVER } from './os'
import { codeChallengeSchema, pairCodeSchema } from './pairing'
import { protocolSchema } from './version'

// `messages-control@1`, the local socket
// between the two parts of the Grover desktop app. The Messages part (the nested login item that
// holds Full Disk Access) listens on `~/Library/Application Support/Grover/messages/control.sock`
// and accepts a connection only from a peer whose code signature is the browser part's. One JSON
// object per line each way; every request carries an `id` its answer repeats.
//
//   browser part ─ { v: 1, id, cmd: 'status' } ──────────────────────────────► Messages part
//   browser part ◄ { v: 1, id, ok: true, status: { version, state, paused, permissions, … } }
//   browser part ─ { v: 1, id, cmd: 'pair_begin' } ─► { ok: true, challenge }   (the verifier stays in the part)
//   browser part ─ { v: 1, id, cmd: 'pair', code } ─► the part previews, confirms, redeems
//
// What never crosses it: a message, a chat, a name, a handle, a token or a verifier. The
// status is state, versions and permission states only; `pair` carries the one-use code and
// nothing else (no host: the part's host is fixed at build).

export const CONTROL_PROTOCOL = 'messages-control@1'
export const CONTROL_VERSION = 1

/** The socket's path under the person's home folder (its folder is `0700`). */
export const CONTROL_SOCKET_PATH = 'Library/Application Support/Grover/messages/control.sock'

/** The longest line either side reads; a longer one closes the connection. */
export const CONTROL_LINE_MAX = 4096

/** The bundle id of the Messages part (the login item the browser part registers). */
export const MESSAGES_PART_ID = 'ai.trygrover.desktop.messages'
/** The browser part's bundle id: the identity the part's peer check requires. */
export const DESKTOP_APP_ID = 'ai.trygrover.desktop'

/** Every command, in the order the design lists them. */
export const CONTROL_COMMANDS = [
  'status',
  'pair_begin',
  'pair',
  'pause',
  'resume',
  'show_exclusions',
  'check_automation',
  'forget',
  'restart',
] as const
export type ControlCommand = (typeof CONTROL_COMMANDS)[number]

const head = {
  v: z.literal(CONTROL_VERSION),
  id: z
    .number()
    .int()
    .min(0)
    .max(2 ** 31),
}
const bare = <C extends Exclude<ControlCommand, 'pair'>>(cmd: C) =>
  z.strictObject({ ...head, cmd: z.literal(cmd) })

/** A request from the browser part (strict both ways: two builds of one app). */
export const controlRequestSchema = z.discriminatedUnion('cmd', [
  bare('status'),
  bare('pair_begin'),
  z.strictObject({ ...head, cmd: z.literal('pair'), code: pairCodeSchema }),
  bare('pause'),
  bare('resume'),
  bare('show_exclusions'),
  bare('check_automation'),
  bare('forget'),
  bare('restart'),
])
export type ControlRequest = z.infer<typeof controlRequestSchema>

/** Where the part's own connection stands (its socket as the texts child device). */
export const MESSAGES_PART_STATES = [
  'unpaired',
  'connecting',
  'connected',
  'reconnecting',
  'ended',
] as const
export type MessagesPartState = (typeof MESSAGES_PART_STATES)[number]

const permissionState = z.enum(PERMISSION_STATES)

/**
 * the part's status. State, versions and the two permissions only: there is no field a
 * message, a chat, a name, a handle or a token could ride in.
 */
export const messagesStatusSchema = z.strictObject({
  /** The part's version (`CFBundleShortVersionString`): the app restarts it on a mismatch. */
  version: z.string().regex(SEMVER),
  /** The device protocol it speaks. */
  protocol: protocolSchema,
  state: z.enum(MESSAGES_PART_STATES),
  paused: z.boolean(),
  permissions: z.strictObject({
    full_disk_access: permissionState,
    automation_messages: permissionState,
  }),
})
export type MessagesStatus = z.infer<typeof messagesStatusSchema>

/** Why a command was refused. One word each; no detail rides along. */
export const CONTROL_ERRORS = [
  /** A line that is not a request this version knows. */
  'bad_request',
  /** `pair` without a `pair_begin` first, or after its verifier was used. */
  'pair_not_begun',
  /** The person chose Don't Allow in the part's own dialog. */
  'pair_declined',
  /** The API refused the code (used, expired, unknown, or the wrong verifier). */
  'pair_refused',
  /** The API could not be reached. */
  'network',
  /** A command that needs a pairing, on an unpaired part. */
  'not_paired',
] as const
export type ControlError = (typeof CONTROL_ERRORS)[number]

/** An answer: `ok` with what the command returns, or a refusal. */
export const controlAnswerSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ...head,
    ok: z.literal(true),
    /** `status`, and every command that changes state, answers the status after it. */
    status: messagesStatusSchema.exactOptional(),
    /** `pair_begin`: the PKCE challenge (S256) of the verifier the part keeps. */
    challenge: codeChallengeSchema.exactOptional(),
  }),
  z.strictObject({ ...head, ok: z.literal(false), error: z.enum(CONTROL_ERRORS) }),
])
export type ControlAnswer = z.infer<typeof controlAnswerSchema>

/** A request as one line (validated first: strict send). */
export function encodeControlRequest(request: ControlRequest): string {
  return JSON.stringify(controlRequestSchema.parse(request))
}

/** An answer line read; null for anything that is not one (the connection is then closed). */
export function readControlAnswer(line: string): ControlAnswer | null {
  if (line.length > CONTROL_LINE_MAX) return null
  try {
    const r = controlAnswerSchema.safeParse(JSON.parse(line))
    return r.success ? r.data : null
  } catch {
    return null
  }
}
