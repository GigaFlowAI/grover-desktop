import { z } from 'zod'
import type { RpcFrame } from '../frames'
import type { JsonValue } from '../json'
import { toolLinkSchema } from './links'

// the `browser.tabs` capability: its tool
// names, and the `tab` and `step` notifications a desktop sends up inside an `rpc` frame (a
// JSON-RPC notification: a `method` and no `id`). The tools' input schemas and `readOnlyHint`s
// live with the Grover desktop app's tools, whose `tools/list` must name exactly these (the app's
// own tests check). The `*Schema` names are strict (what the desktop sends); `readTabNotice` is
// the server's tolerant read. The tools are reads only: Grover never clicks, types, selects or
// presses in a tab, so the acts are not listed. A step notice's `tool`
// stays a free string, so an older desktop's act notice still reads.

export const TAB_TOOL_NAMES = [
  'tab_open',
  'tab_list',
  'tab_finish',
  'tab_close',
  'navigate',
  'snapshot',
  'screenshot',
  'read',
  'scroll',
  'wait_for',
] as const
export type TabToolName = (typeof TAB_TOOL_NAMES)[number]

/** the notifications' JSON-RPC methods. */
export const TAB_NOTICE_METHOD = 'notifications/grover/tab'
export const STEP_NOTICE_METHOD = 'notifications/grover/step'

/** The desktop's own id of a tab. */
export const tabKeySchema = z.string().min(1).max(100)
/** Why the desktop failed a tab: its page crashed, it sat idle, or its debugger detached. */
export const TAB_FAIL_REASONS = ['pane_crashed', 'idle', 'debugger_detached'] as const
export const TAB_NOTICE_STATES = ['open', 'closed', 'failed'] as const
export const STEP_NOTICE_STATES = ['started', 'settled', 'failed'] as const
/** how `tab_finish` says a tab went. */
export const TAB_OUTCOMES = ['done', 'failed'] as const
export type TabOutcome = (typeof TAB_OUTCOMES)[number]

/** a `tab` notification per change. `url` is origin and path only. */
export const tabNoticeSchema = z.strictObject({
  tab: tabKeySchema,
  state: z.enum(TAB_NOTICE_STATES),
  title: z.string().max(300),
  url: z.string().max(2000),
  loading: z.boolean(),
  reason: z.enum(TAB_FAIL_REASONS).exactOptional(),
})
export type TabNotice = z.infer<typeof tabNoticeSchema>

/**
 * a `step` notification per call; `summary` is one masked line. From protocol 1.1:
 * a settled `tab_finish` step carries its `outcome`, which finishes the tab. A 1.0 desktop sends
 * no `outcome`; its notices still parse, and its tab is not finished by the step.
 */
export const stepNoticeSchema = z.strictObject({
  tab: tabKeySchema,
  callId: z.string().min(1).max(100),
  tool: z.string().min(1).max(60),
  state: z.enum(STEP_NOTICE_STATES),
  summary: z.string().max(300),
  code: z.string().max(60).exactOptional(),
  outcome: z.enum(TAB_OUTCOMES).exactOptional(),
})
export type StepNotice = z.infer<typeof stepNoticeSchema>

const notification = <M extends string, P extends z.ZodType>(method: M, params: P) =>
  z.strictObject({ jsonrpc: z.literal('2.0'), method: z.literal(method), params })

export const tabNotificationSchema = notification(TAB_NOTICE_METHOD, tabNoticeSchema)
export const stepNotificationSchema = notification(STEP_NOTICE_METHOD, stepNoticeSchema)

// ───────────────────────── tolerant receive ─────────────────────────

const receivedNotification = z.object({
  jsonrpc: z.literal('2.0'),
  method: z.string().max(100),
  params: z.json(),
})
const receivedTab = z.object({
  tab: tabKeySchema,
  state: z.enum(TAB_NOTICE_STATES),
  title: z.string().max(300),
  url: z.string().max(2000),
  // A reason this build doesn't know is dropped, never the notice.
  reason: z.enum(TAB_FAIL_REASONS).optional().catch(undefined),
})
const receivedStep = z.object({
  tab: tabKeySchema,
  callId: z.string().min(1).max(100),
  tool: z.string().min(1).max(60),
  state: z.enum(STEP_NOTICE_STATES),
  summary: z.string().max(300),
  outcome: z.enum(TAB_OUTCOMES).optional().catch(undefined),
})

/** A tab or step notice as a server reads it: unknown fields stripped. */
export type ReceivedTabNotice =
  | ({ readonly kind: 'tab' } & Readonly<z.infer<typeof receivedTab>>)
  | ({ readonly kind: 'step' } & Readonly<z.infer<typeof receivedStep>>)

/**
 * a device's JSON-RPC message as a tab or step notice, or null for anything else
 * (an answer, another notification, or a notice missing a field: dropped whole, never half).
 * `outcome` is kept only on a settled `tab_finish` step.
 */
export function readTabNotice(message: RpcFrame['message'] | JsonValue): ReceivedTabNotice | null {
  try {
    const n = receivedNotification.safeParse(message)
    if (!n.success) return null
    if (n.data.method === TAB_NOTICE_METHOD) {
      const p = receivedTab.safeParse(n.data.params)
      if (!p.success) return null
      const { reason, ...rest } = p.data
      return { kind: 'tab', ...rest, ...(reason ? { reason } : {}) }
    }
    if (n.data.method === STEP_NOTICE_METHOD) {
      const p = receivedStep.safeParse(n.data.params)
      if (!p.success) return null
      const { outcome, ...rest } = p.data
      const finishes = outcome && rest.tool === 'tab_finish' && rest.state === 'settled'
      return { kind: 'step', ...rest, ...(finishes ? { outcome } : {}) }
    }
    return null
  } catch {
    // A pathologically nested value can exhaust the stack inside zod: unreadable, never a throw.
    return null
  }
}

// ───────────────────────── frames and act answers (protocol 1.2) ─────────────────────────

/** a tab's frames: JPEG q60, at most 1280 px wide and 200 KB, 2 a second. */
export const TAB_FRAME_LIMITS = {
  jpegMaxBytes: 200 * 1024,
  maxWidth: 1280,
  quality: 60,
  perSecondMax: 2,
} as const
/** an act's proof: each side's masked JPEG at most 300 KB, its diff at most 200 lines. */
export const TAB_PROOF_LIMITS = { jpegMaxBytes: 300 * 1024, diffMaxLines: 200 } as const
/** The base64 length of `bytes` bytes. */
export const base64Length = (bytes: number): number => Math.ceil(bytes / 3) * 4
/** A received frame's JPEG is read up to the socket's own frame cap (2 MB), then judged by the server. */
const RECEIVED_JPEG_MAX = 2_000_000

/** the frame notification (up) and the server's ask for frames (down, no answer). */
export const FRAME_NOTICE_METHOD = 'notifications/grover/frame'
export const FRAMES_REQUEST_METHOD = 'grover/frames'

/** one frame of a tab; the desktop's `seq` rises by one per sent frame. */
export const frameNoticeSchema = z.strictObject({
  tab: tabKeySchema,
  seq: z.number().int().min(0),
  jpeg: z.string().max(base64Length(TAB_FRAME_LIMITS.jpegMaxBytes)),
})
export type FrameNotice = z.infer<typeof frameNoticeSchema>

/** the server asks for a tab's frames at `fps`; 0 stops them. */
export const framesRequestSchema = z.strictObject({
  tab: tabKeySchema,
  fps: z.number().min(0).max(TAB_FRAME_LIMITS.perSecondMax),
})
export type FramesRequest = z.infer<typeof framesRequestSchema>

export const frameNotificationSchema = notification(FRAME_NOTICE_METHOD, frameNoticeSchema)
export const framesNotificationSchema = notification(FRAMES_REQUEST_METHOD, framesRequestSchema)

/** one side of an act's proof. The JPEG is masked before it leaves the device. */
const proofSideSchema = z.strictObject({
  url: z.string().max(2000),
  title: z.string().max(300),
  jpeg: z.string().max(base64Length(TAB_PROOF_LIMITS.jpegMaxBytes)),
})
/** an act's proof: the page before and after, and the masked snapshot diff. */
export const tabProofSchema = z.strictObject({
  before: proofSideSchema,
  after: proofSideSchema,
  /** A line diff of the two accessibility snapshots, masked, at most 200 lines. */
  diff: z.array(z.string().max(500)).max(TAB_PROOF_LIMITS.diffMaxLines),
})
export type TabProof = z.infer<typeof tabProofSchema>

/** a tab tool's `structuredContent`: an act's has `proof`; a read's has `data` and none. */
export const tabAnswerSchema = z.strictObject({
  data: z.string().max(200_000).exactOptional(),
  links: z.array(toolLinkSchema).max(12),
  proof: tabProofSchema.exactOptional(),
})
export type TabAnswer = z.infer<typeof tabAnswerSchema>

const receivedFrame = z.object({
  tab: tabKeySchema,
  seq: z.number().int().min(0),
  jpeg: z.string().max(RECEIVED_JPEG_MAX),
})
export type ReceivedFrameNotice = Readonly<z.infer<typeof receivedFrame>>

/**
 * a device's JSON-RPC message as a frame notice, or null for anything else. The
 * JPEG's size is not judged here: the server refuses a frame over the cap itself and logs
 * it.
 */
export function readFrameNotice(
  message: RpcFrame['message'] | JsonValue,
): ReceivedFrameNotice | null {
  try {
    const n = receivedNotification.safeParse(message)
    if (!n.success || n.data.method !== FRAME_NOTICE_METHOD) return null
    const p = receivedFrame.safeParse(n.data.params)
    return p.success ? p.data : null
  } catch {
    return null
  }
}

const receivedSide = z.object({
  url: z.string().max(2000),
  title: z.string().max(300),
  jpeg: z.string().max(base64Length(TAB_PROOF_LIMITS.jpegMaxBytes)),
})
const receivedAnswer = z.object({
  // A link that doesn't parse is dropped, never the answer.
  links: z
    .array(z.json())
    .max(12)
    .transform((ls) => ls.flatMap((l) => toolLinkSchema.safeParse(l).data ?? [])),
  proof: z
    .object({
      before: receivedSide,
      after: receivedSide,
      diff: z.array(z.string().max(500)).max(TAB_PROOF_LIMITS.diffMaxLines),
    })
    .optional(),
})
export type ReceivedTabAnswer = Readonly<z.infer<typeof receivedAnswer>>

/**
 * a tab tool's answer (`structuredContent`) as the server reads it to cite it: its
 * links and, for an act, its proof; unknown fields stripped, a link that doesn't parse dropped and
 * `data` dropped (a read's page text is never cited). Null when the rest doesn't parse.
 */
export function readTabAnswer(structured: JsonValue): ReceivedTabAnswer | null {
  try {
    const a = receivedAnswer.safeParse(structured)
    if (!a.success) return null
    return a.data.proof ? { links: a.data.links, proof: a.data.proof } : { links: a.data.links }
  } catch {
    return null
  }
}
