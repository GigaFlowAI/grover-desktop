import {
  FRAME_NOTICE_METHOD,
  FRAMES_REQUEST_METHOD,
  STEP_NOTICE_METHOD,
  TAB_FRAME_LIMITS,
  TAB_NOTICE_METHOD,
  TAB_PROOF_LIMITS,
  frameNotificationSchema,
  framesNotificationSchema,
  stepNotificationSchema,
  tabAnswerSchema,
  tabNotificationSchema,
  tabProofSchema,
  type RpcFrame,
  type TabAnswer,
  type TabProof,
} from '@grover/device-protocol'
import { z } from 'zod'
import { tabIdSchema } from './bridge'
import { tabOpenInputSchema, refSchema } from './tabs'

// the device channel. The
// desktop is a local-connector device whose tools are its tabs. the frames,
// the socket's limits and the tool link come from `@grover/device-protocol`, the one contract the
// desktop and Grover share (imported, never copied); `device-frames.rules.spec.ts` parses the
// package's fixtures, and so do the `tab` and `step` notices and the `quitting` frame. This file
// adds only what is the desktop's own: its hello, its tab tools, their answers and its frames.
// Imports zod, the protocol package and its siblings.

export {
  LOCAL_SOCKET_PATH,
  LOCAL_FRAME_MAX,
  LOCAL_PING_MS,
  jsonRpcMessageSchema,
  deviceFailureSchema,
  rpcFrameSchema,
  type RpcFrame,
  nudgeFrameSchema,
  helloFrameSchema,
  type HelloFrame,
  manifestFrameSchema,
  type ManifestFrame,
  deviceFrameSchema,
  type DeviceFrame,
  PROTOCOL,
  toolLinkSchema,
  type ToolLink,
  readServerFrame,
  quittingFrameSchema,
  type QuittingFrame,
  tabNoticeSchema,
  stepNoticeSchema,
  tabNotificationSchema,
  stepNotificationSchema,
  frameNoticeSchema,
  framesRequestSchema,
  frameNotificationSchema,
  framesNotificationSchema,
} from '@grover/device-protocol'

// ───────────────────────── the desktop's hello ─────────────────────────

/**
 * the desktop's hello is the protocol's `hello { protocol, manifest,
 * tools }`; the manifest comes from the capability registry and is sent again, whole, in a
 * `manifest` frame whenever it changes. Its vendor is the device token's, never the frame's.
 */
export { DESKTOP_VENDOR } from '@grover/device-protocol'

// ───────────────────────── limits ─────────────────────────

export const DEVICE_LIMITS = {
  concurrentCalls: 4,
  stepTimeoutMs: 30_000,
  proofJpegMaxBytes: TAB_PROOF_LIMITS.jpegMaxBytes,
  proofDiffMaxLines: TAB_PROOF_LIMITS.diffMaxLines,
  frameJpegMaxBytes: TAB_FRAME_LIMITS.jpegMaxBytes,
  frameMaxWidth: TAB_FRAME_LIMITS.maxWidth,
  frameQuality: TAB_FRAME_LIMITS.quality,
  framesPerSecondActing: TAB_FRAME_LIMITS.perSecondMax,
  framesPerSecondIdle: 1,
} as const

// ───────────────────────── the relayed MCP methods ─────────────────────────

export const RPC_METHODS = ['initialize', 'ping', 'tools/list', 'tools/call'] as const
export const METHOD_NOT_FOUND = -32601
export const jsonRpcIdSchema = z.union([z.string(), z.number().int()])
export const rpcRequestSchema = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: jsonRpcIdSchema,
  method: z.string().min(1).max(100),
  params: z.record(z.string(), z.json()).optional(),
})
export type RpcRequest = z.infer<typeof rpcRequestSchema>
/** a request without an `id` (e.g. `notifications/initialized`) gets no reply. */
export const rpcNotificationSchema = z.strictObject({
  jsonrpc: z.literal('2.0'),
  method: z.string().min(1).max(100),
  params: z.record(z.string(), z.json()).optional(),
})
/** What the API may send down in an rpc frame: a request, or a notification. */
export const inboundMessageSchema = z.union([rpcRequestSchema, rpcNotificationSchema])
export const toolsCallParamsSchema = z.strictObject({
  name: z.string().min(1).max(60),
  arguments: z.record(z.string(), z.json()).default({}),
})

// ───────────────────────── the tab tools ─────────────────────────

const tab = { tab: tabIdSchema }
const historySchema = z.enum(['back', 'forward', 'reload'])

/** name, description, input schema and `readOnlyHint`. No `evaluate`. */
export const TAB_TOOLS = [
  tool('tab_open', 'Open a page in a new tab on this computer.', true, tabOpenInputSchema),
  tool('tab_list', 'List the open tabs.', true, z.strictObject({})),
  tool(
    'tab_finish',
    'Say a tab is finished and how it went.',
    true,
    z.strictObject({
      ...tab,
      outcome: z.enum(['done', 'failed']),
      summary: z.string().max(500),
    }),
  ),
  tool('tab_close', 'Close a tab.', true, z.strictObject(tab)),
  tool(
    'navigate',
    'Go to a URL, or back, forward or reload.',
    true,
    z
      .strictObject({
        ...tab,
        url: tabOpenInputSchema.shape.url.exactOptional(),
        history: historySchema.exactOptional(),
      })
      .refine(
        (a) => (a.url === undefined) !== (a.history === undefined),
        'a url or a history step',
      ),
  ),
  tool('snapshot', 'The page as accessibility lines with element refs.', true, z.strictObject(tab)),
  tool('screenshot', 'A picture of the page.', true, z.strictObject(tab)),
  tool(
    'read',
    'The text of the page, or of one element.',
    true,
    z.strictObject({ ...tab, ref: refSchema.exactOptional() }),
  ),
  tool(
    'scroll',
    'Scroll the page, or one element.',
    true,
    z.strictObject({
      ...tab,
      to: z.enum(['up', 'down', 'top', 'bottom']),
      ref: refSchema.exactOptional(),
    }),
  ),
  tool(
    'wait_for',
    'Wait for text, an element or a URL.',
    true,
    z
      .strictObject({
        ...tab,
        text: z.string().max(200).exactOptional(),
        ref: refSchema.exactOptional(),
        url: z.string().max(2000).exactOptional(),
        timeoutMs: z.number().int().min(1).max(30_000).exactOptional(),
      })
      .refine((a) => [a.text, a.ref, a.url].filter((v) => v !== undefined).length === 1, 'one of'),
  ),
  tool('click', 'Click an element.', false, z.strictObject({ ...tab, ref: refSchema })),
  tool(
    'type',
    'Type into an element.',
    false,
    z.strictObject({
      ...tab,
      ref: refSchema,
      text: z.string().max(5000),
      submit: z.boolean().exactOptional(),
    }),
  ),
  tool(
    'select',
    'Choose an option of a list.',
    false,
    z.strictObject({ ...tab, ref: refSchema, value: z.string().max(500) }),
  ),
  tool('press', 'Press a key.', false, z.strictObject({ ...tab, key: z.string().min(1).max(40) })),
] as const

function tool<N extends string, S extends z.ZodType>(
  name: N,
  description: string,
  readOnlyHint: boolean,
  input: S,
): {
  readonly name: N
  readonly description: string
  readonly readOnlyHint: boolean
  readonly input: S
} {
  return { name, description, readOnlyHint, input }
}
export type TabToolName = (typeof TAB_TOOLS)[number]['name']
export const TAB_TOOL_NAMES: readonly TabToolName[] = TAB_TOOLS.map((t) => t.name)

/** the answer to `tools/list`, one MCP tool per entry, `annotations.readOnlyHint` honest. */
export function toolsList(): {
  name: string
  description: string
  inputSchema: z.core.JSONSchema.JSONSchema
  annotations: { readOnlyHint: boolean }
}[] {
  return TAB_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: z.toJSONSchema(t.input, { io: 'input', unrepresentable: 'any' }),
    annotations: { readOnlyHint: t.readOnlyHint },
  }))
}

/** an act's proof and a tool's answer are the protocol's (the server cites them). */
export const proofSchema = tabProofSchema
export type Proof = TabProof
export const toolAnswerSchema = tabAnswerSchema
export type ToolAnswer = TabAnswer

/** The `tools/call` result as MCP carries it. */
export const toolCallResultSchema = z.strictObject({
  content: z.array(z.strictObject({ type: z.literal('text'), text: z.string() })).max(8),
  structuredContent: toolAnswerSchema.exactOptional(),
  isError: z.boolean().exactOptional(),
})
export type ToolCallResult = z.infer<typeof toolCallResultSchema>

// ───────────────────────── the messages ─────────────────────────

/**
 * `tab`, `step`, the frame notice and the API's `frames { tab, fps }` ask
 * (`fps` 0 stops; down, no answer) are the protocol's (1.2 for the frames).
 */
export const NOTIFY = {
  tab: TAB_NOTICE_METHOD,
  step: STEP_NOTICE_METHOD,
  frame: FRAME_NOTICE_METHOD,
  frames: FRAMES_REQUEST_METHOD,
} as const

/** What the desktop sends up inside an `rpc` frame, besides answers. */
export const deviceNotificationSchema = z.discriminatedUnion('method', [
  tabNotificationSchema,
  stepNotificationSchema,
  frameNotificationSchema,
])
export type DeviceNotification = z.infer<typeof deviceNotificationSchema>
export type FramesNotification = z.infer<typeof framesNotificationSchema>

/** An `rpc` frame (up) carrying a notification; `callId` is fresh per notification. */
export function notificationFrame(callId: string, message: DeviceNotification): RpcFrame {
  return { type: 'rpc', callId, message }
}
