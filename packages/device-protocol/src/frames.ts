import { z } from 'zod'
import { CAPABILITY_IDS, catalogVersions, isCapabilityId, type CapabilityId } from './capabilities'
import type { JsonValue } from './json'
import {
  manifestSchema,
  readManifest,
  type IgnoredCapability,
  type Manifest,
  type ManifestSender,
} from './manifest'
import { deviceNameSchema, PERMISSIONS } from './os'
import {
  PTY_PLAN_FRAME,
  ptyGrantSchema,
  ptyPlanAnswerFrameSchema,
  ptyPlanAskFrameSchema,
  ptyPlanSchema,
  type PtyPlanAnswerFrame,
  type PtyPlanAskFrame,
} from './pty-plan'
import { PROTOCOL, PROTOCOL_MAJOR, negotiate, parseProtocol, protocolSchema } from './version'

// the device socket's
// frames. A device dials `wss://<host>/api/v1/local/socket`; nothing listens on the device. The
// `*Schema` names are strict: what a sender builds and validates before it sends. The `read*`
// functions are what a receiver uses: unknown fields are stripped, an unknown frame type is
// ignored, an unknown capability is dropped and named, and none of these closes the socket.

/** the socket's path under the API's base URL. */
export const LOCAL_SOCKET_PATH = '/local/socket'
/** a frame is at most this many bytes. */
export const LOCAL_FRAME_MAX = 2_000_000
/** keep-alive pings, under every load balancer's idle timeout (60 s by default). */
export const LOCAL_PING_MS = 30_000
/** the most tools a device's `tools/list` may offer. */
export const TOOLS_MAX = 64

const toolsSchema = z.array(z.json()).max(TOOLS_MAX)
const versionSchema = z.number().int().min(1).max(10_000)

// ───────────────────────── device → server ─────────────────────────

/** the first frame: the device's protocol, its manifest and its own `tools/list`. */
export const helloFrameSchema = z.strictObject({
  type: z.literal('hello'),
  protocol: protocolSchema,
  manifest: manifestSchema,
  tools: toolsSchema,
  // the computer's own name ("Dana's MacBook Pro"), so a renamed or already paired
  // computer shows it. Not part of the manifest, which carries no name.
  name: deviceNameSchema.exactOptional(),
})
export type HelloFrame = z.infer<typeof helloFrameSchema>

/** the whole manifest again, whenever any field changes (at most one a second). */
export const manifestFrameSchema = z.strictObject({
  type: z.literal('manifest'),
  manifest: manifestSchema,
})
export type ManifestFrame = z.infer<typeof manifestFrameSchema>

/** a content-free nudge that texts changed (the `texts.watch` capability's frame). */
export const nudgeFrameSchema = z.strictObject({
  type: z.literal('changed'),
  count: z.number().int().min(0).max(1_000_000),
})
export type NudgeFrame = z.infer<typeof nudgeFrameSchema>

/**
 * the app is quitting, sent once by its main process just
 * before it closes the socket. The server then fails the device's open work at once; a socket
 * that drops without it is a lost connection, which keeps that work.
 */
export const quittingFrameSchema = z.strictObject({ type: z.literal('quitting') })
export type QuittingFrame = z.infer<typeof quittingFrameSchema>

/** how often the desktop beats each live agent session it hosts. */
export const AGENT_SESSION_HEARTBEAT_MS = 60_000

/**
 * the desktop's heartbeat for one live agent session it hosts, every
 * `AGENT_SESSION_HEARTBEAT_MS`. It carries the session's id only: no token, no bytes. The server
 * keeps that session's MCP token alive while the beats come (it expires 3 minutes after the last).
 */
export const agentSessionHeartbeatFrameSchema = z.strictObject({
  type: z.literal('agent_session.heartbeat'),
  sessionId: z.string().min(1).max(100),
})
export type AgentSessionHeartbeatFrame = z.infer<typeof agentSessionHeartbeatFrameSchema>

/** One JSON-RPC 2.0 message (a request, a notification or an answer). */
export const jsonRpcMessageSchema = z.looseObject({ jsonrpc: z.literal('2.0') })

/** What a device may say instead of an answer; `device_offline` and the rest are Grover's own. */
export const deviceFailureSchema = z.discriminatedUnion('code', [
  z.strictObject({ code: z.literal('device_paused') }),
  z.strictObject({ code: z.literal('needs_permission'), permission: z.enum(PERMISSIONS) }),
  z.strictObject({ code: z.literal('not_sent') }),
])
export type DeviceFailure = z.infer<typeof deviceFailureSchema>

/**
 * a call's frame, both ways. Down: `{ type: 'rpc', callId, message: <request> }`. Up:
 * `{ type: 'rpc', callId, message: <answer> }` or `{ type: 'rpc', callId, failure }`.
 */
export const rpcFrameSchema = z.strictObject({
  type: z.literal('rpc'),
  callId: z.uuid(),
  message: jsonRpcMessageSchema.optional(),
  failure: deviceFailureSchema.optional(),
})
export type RpcFrame = z.infer<typeof rpcFrameSchema>

/**
 * Every frame a protocol-1 device sends (`quitting` from 1.1; `agent_session.heartbeat` and `pty.plan`
 * from 1.4).
 */
export const deviceFrameSchema = z.discriminatedUnion('type', [
  helloFrameSchema,
  manifestFrameSchema,
  nudgeFrameSchema,
  rpcFrameSchema,
  quittingFrameSchema,
  agentSessionHeartbeatFrameSchema,
  ptyPlanAskFrameSchema,
])
export type DeviceFrame = z.infer<typeof deviceFrameSchema>

// ───────────────────────── server → device ─────────────────────────

/**
 * the server's answer to `hello`: the version both use, its features, and the
 * capabilities the server serves at their versions. The device serves only capabilities both know,
 * at the lower version.
 */
export const welcomeFrameSchema = z.strictObject({
  type: z.literal('welcome'),
  protocol: protocolSchema,
  features: z.array(z.string().min(1).max(60)).max(64),
  capabilities: z.partialRecord(z.enum(CAPABILITY_IDS), versionSchema),
})
export type WelcomeFrame = z.infer<typeof welcomeFrameSchema>

/** Every frame a protocol-1 server sends (`pty.plan` from 1.4). */
export const serverFrameSchema = z.discriminatedUnion('type', [
  welcomeFrameSchema,
  rpcFrameSchema,
  ptyPlanAnswerFrameSchema,
])
export type ServerFrame = z.infer<typeof serverFrameSchema>

/**
 * the `welcome` for a device's `hello` protocol: the negotiated version, its features and
 * this build's catalog. Null when the device speaks another major.
 */
export function welcomeFor(deviceProtocol: string): WelcomeFrame | null {
  const n = negotiate(PROTOCOL, deviceProtocol)
  if (!n.ok) return null
  return {
    type: 'welcome',
    protocol: n.protocol,
    features: [...n.features],
    capabilities: catalogVersions(),
  }
}

// ───────────────────────── tolerant receive ─────────────────────────

const receivedType = z.object({ type: z.string().min(1).max(60) })
const receivedHello = z.object({
  type: z.literal('hello'),
  protocol: z.string().max(20),
  manifest: z.json(),
  tools: toolsSchema,
  // A name that doesn't fit is dropped, never a reason to refuse the hello.
  name: deviceNameSchema.optional().catch(undefined),
})
const receivedManifestFrame = z.object({ type: z.literal('manifest'), manifest: z.json() })
const receivedNudge = z.object(nudgeFrameSchema.shape)
const receivedHeartbeat = z.object({
  type: z.literal('agent_session.heartbeat'),
  sessionId: z.string().min(1).max(100),
})
const receivedFailure = z.discriminatedUnion('code', [
  z.object({ code: z.literal('device_paused') }),
  z.object({ code: z.literal('needs_permission'), permission: z.enum(PERMISSIONS) }),
  z.object({ code: z.literal('not_sent') }),
])
const receivedRpc = z.object({
  type: z.literal('rpc'),
  callId: z.uuid(),
  message: jsonRpcMessageSchema.optional(),
  failure: receivedFailure.optional(),
})
const receivedPtyPlanAsk = z.object({
  type: z.literal(PTY_PLAN_FRAME),
  rid: z.uuid(),
  grant: ptyGrantSchema,
})
const planShape = ptyPlanSchema.shape
const receivedPtyPlan = z.object({
  ...planShape,
  files: z.array(z.object(planShape.files.element.shape)).max(64),
  signals: z.array(z.object(planShape.signals.element.shape)).max(8),
})
const receivedPtyPlanAnswer = z
  .object({
    type: z.literal(PTY_PLAN_FRAME),
    rid: z.uuid(),
    plan: receivedPtyPlan.exactOptional(),
    refused: z.enum(['grant']).exactOptional(),
  })
  .refine((f) => (f.plan === undefined) !== (f.refused === undefined))
const receivedWelcome = z.object({
  type: z.literal('welcome'),
  protocol: protocolSchema,
  features: z.array(z.string().min(1).max(60)).max(64),
  capabilities: z.record(z.string(), z.json()),
})

/** A device frame as a receiver sees it: its manifest already read. */
export type ReceivedDeviceFrame =
  | {
      readonly type: 'hello'
      readonly protocol: string
      readonly manifest: Manifest
      readonly tools: JsonValue[]
      readonly name?: string
    }
  | ManifestFrame
  | NudgeFrame
  | RpcFrame
  | QuittingFrame
  | AgentSessionHeartbeatFrame
  | PtyPlanAskFrame

/**
 * What the server knows of a device from its token. a pre-protocol hello (no `protocol`)
 * is unreadable; the capability manifest is the only thing the server gates on.
 */
export type DeviceSender = ManifestSender

export type DeviceFrameRead =
  | {
      readonly ok: true
      readonly frame: ReceivedDeviceFrame
      /** Manifest keys dropped on receipt; log each as `capability_ignored`. */
      readonly ignored: readonly IgnoredCapability[]
    }
  | { readonly ok: false; readonly why: 'unreadable' }
  /** A frame type this build doesn't know: ignored, the socket stays open. */
  | { readonly ok: false; readonly why: 'unknown_type'; readonly type: string }
  /** A hello of another protocol major. */
  | { readonly ok: false; readonly why: 'unsupported_protocol'; readonly protocol: string }

const UNREADABLE = { ok: false, why: 'unreadable' } as const

/**
 * one frame a device sent, read by the server. `input` is the parsed JSON;
 * `sender` is what the server knows of the device from its token.
 */
export function readDeviceFrame(input: JsonValue, sender: DeviceSender): DeviceFrameRead {
  try {
    return readDeviceFrameOrThrow(input, sender)
  } catch {
    // A pathologically nested value can exhaust the stack inside zod: unreadable, never a throw.
    return UNREADABLE
  }
}

function readDeviceFrameOrThrow(input: JsonValue, sender: DeviceSender): DeviceFrameRead {
  const head = receivedType.safeParse(input)
  if (!head.success) return UNREADABLE
  const ok = (frame: ReceivedDeviceFrame, ignored: readonly IgnoredCapability[] = []) =>
    ({ ok: true, frame, ignored }) as const
  switch (head.data.type) {
    case 'hello': {
      // a pre-protocol hello (no `protocol`, no manifest) fails here: unreadable.
      const hello = receivedHello.safeParse(input)
      if (!hello.success) return UNREADABLE
      const v = parseProtocol(hello.data.protocol)
      if (!v) return UNREADABLE
      if (v.major !== PROTOCOL_MAJOR)
        return { ok: false, why: 'unsupported_protocol', protocol: hello.data.protocol }
      const m = readManifest(hello.data.manifest, sender)
      if (!m.ok) return UNREADABLE
      return ok(
        {
          type: 'hello',
          protocol: hello.data.protocol,
          manifest: m.manifest,
          tools: hello.data.tools,
          ...(hello.data.name === undefined ? {} : { name: hello.data.name }),
        },
        m.ignored,
      )
    }
    case 'manifest': {
      const f = receivedManifestFrame.safeParse(input)
      if (!f.success) return UNREADABLE
      const m = readManifest(f.data.manifest, sender)
      return m.ok ? ok({ type: 'manifest', manifest: m.manifest }, m.ignored) : UNREADABLE
    }
    case 'changed': {
      const f = receivedNudge.safeParse(input)
      return f.success ? ok(f.data) : UNREADABLE
    }
    case 'rpc': {
      const f = receivedRpc.safeParse(input)
      return f.success ? ok(f.data) : UNREADABLE
    }
    case 'quitting':
      return ok({ type: 'quitting' })
    case 'agent_session.heartbeat': {
      const f = receivedHeartbeat.safeParse(input)
      return f.success ? ok(f.data) : UNREADABLE
    }
    case PTY_PLAN_FRAME: {
      const f = receivedPtyPlanAsk.safeParse(input)
      return f.success ? ok(f.data) : UNREADABLE
    }
    default:
      return { ok: false, why: 'unknown_type', type: head.data.type }
  }
}

export type ServerFrameRead =
  | {
      readonly ok: true
      readonly frame: ServerFrame
      /** Capability ids in a `welcome` this build doesn't know: dropped. */
      readonly ignored: readonly string[]
    }
  | { readonly ok: false; readonly why: 'unreadable' }
  | { readonly ok: false; readonly why: 'unknown_type'; readonly type: string }

/** one frame the server sent, read by a device. */
export function readServerFrame(input: JsonValue): ServerFrameRead {
  try {
    return readServerFrameOrThrow(input)
  } catch {
    return UNREADABLE
  }
}

function readServerFrameOrThrow(input: JsonValue): ServerFrameRead {
  const head = receivedType.safeParse(input)
  if (!head.success) return UNREADABLE
  switch (head.data.type) {
    case 'welcome': {
      const f = receivedWelcome.safeParse(input)
      if (!f.success) return UNREADABLE
      const capabilities: Partial<Record<CapabilityId, number>> = {}
      const ignored: string[] = []
      // an id this build doesn't know, or a version it can't read, drops that id only.
      for (const [id, raw] of Object.entries(f.data.capabilities)) {
        const version = versionSchema.safeParse(raw)
        if (isCapabilityId(id) && version.success) capabilities[id] = version.data
        else ignored.push(id.slice(0, 80))
      }
      return { ok: true, frame: { ...f.data, capabilities }, ignored }
    }
    case 'rpc': {
      const f = receivedRpc.safeParse(input)
      return f.success ? { ok: true, frame: f.data, ignored: [] } : UNREADABLE
    }
    case PTY_PLAN_FRAME: {
      const f = receivedPtyPlanAnswer.safeParse(input)
      if (!f.success) return UNREADABLE
      const frame: PtyPlanAnswerFrame = f.data
      return { ok: true, frame, ignored: [] }
    }
    default:
      return { ok: false, why: 'unknown_type', type: head.data.type }
  }
}

// ───────────────────────── JSON-RPC inside an rpc frame ─────────────────────────

/** JSON-RPC's "method not found": a device's answer to a request it doesn't serve. */
export const METHOD_NOT_FOUND = -32601

export type RpcMessageKind = 'request' | 'notification' | 'answer' | 'unreadable'

/**
 * what a JSON-RPC message is. A receiver answers an unknown request `method_not_found`,
 * ignores an unknown notification, and never closes the socket for either.
 */
export function rpcMessageKind(message: JsonValue): RpcMessageKind {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) return 'unreadable'
  if (message['jsonrpc'] !== '2.0') return 'unreadable'
  const id = message['id']
  const hasId = typeof id === 'string' || typeof id === 'number'
  if (typeof message['method'] === 'string') return hasId ? 'request' : 'notification'
  if (hasId && ('result' in message || 'error' in message)) return 'answer'
  return 'unreadable'
}

/** The answer to a request for a method (or a tool) the device doesn't serve. */
export function methodNotFound(id: string | number): {
  readonly jsonrpc: '2.0'
  readonly id: string | number
  readonly error: { readonly code: typeof METHOD_NOT_FOUND; readonly message: string }
} {
  return { jsonrpc: '2.0', id, error: { code: METHOD_NOT_FOUND, message: 'Method not found' } }
}
