import { z } from 'zod'

// The tab protocol: what a session tab and a host (directly, or through the relay) exchange on one
// attachment. A terminal-streaming prototype's stream plus one `host` frame. Binary frames are terminal bytes
// both ways (the pane's output down; keys up, dropped for a viewer). Text frames are JSON:
//
//   host → tab   host {kind, label, remoteInput, notices[]}   first, once per attachment
//                mode {input, reason?}                       after host; again when input is dropped
//                size {cols, rows, owner}                     whenever the size or its owner moves
//                exit {code}                                  when the session ends
//   tab → host   resize {cols, rows}                          applied only for the input role
//
// Senders build frames with the strict schemas; receivers read with `readHostFrame` /
// `readTabFrame`, which drop a field they don't know (a newer minor's) and return null for a frame
// type they don't know, instead of throwing.

export const HOST_KINDS = ['local', 'sandbox'] as const
export type HostKind = (typeof HOST_KINDS)[number]

/** Terminal size bounds (a terminal-streaming prototype's). */
export const COLS = { min: 10, max: 500 } as const
export const ROWS = { min: 5, max: 200 } as const
/** The largest text frame a tab may send. */
export const MAX_TAB_TEXT_FRAME = 64 * 1024

const cols = z.number().int().min(COLS.min).max(COLS.max)
const rows = z.number().int().min(ROWS.min).max(ROWS.max)

/** A chip the tab shows for the host (people-facing text from data, never a host kind's behavior). */
const noticeShape = {
  key: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
  text: z.string().min(1).max(80),
}

const hostShape = {
  type: z.literal('host'),
  kind: z.enum(HOST_KINDS),
  /** "your Mac", "Grover sandbox": what "runs on:" says. */
  label: z.string().min(1).max(80),
  /** Whether the host takes the owner's input and resize from the relay. */
  remoteInput: z.boolean(),
}

const modeShape = {
  type: z.literal('mode'),
  input: z.boolean(),
  reason: z.string().max(200).optional(),
}
const sizeShape = { type: z.literal('size'), cols, rows, owner: z.boolean() }
const exitShape = { type: z.literal('exit'), code: z.number().int().nullable() }
const resizeShape = { type: z.literal('resize'), cols, rows }

// Senders build with the strict schemas: a field this side doesn't define is a mistake. Receivers
// read with the loose ones: a newer minor may add fields, which are dropped, not refused.

export const hostNoticeSchema = z.strictObject(noticeShape)
export const hostFrameSchema = z.strictObject({
  ...hostShape,
  notices: z.array(hostNoticeSchema).max(16),
})
export const modeFrameSchema = z.strictObject(modeShape)
export const sizeFrameSchema = z.strictObject(sizeShape)
export const exitFrameSchema = z.strictObject(exitShape)

export const hostTextFrameSchema = z.discriminatedUnion('type', [
  hostFrameSchema,
  modeFrameSchema,
  sizeFrameSchema,
  exitFrameSchema,
])

export const resizeFrameSchema = z.strictObject(resizeShape)

export const tabTextFrameSchema = z.discriminatedUnion('type', [resizeFrameSchema])

const readHostSchema = z.discriminatedUnion('type', [
  z.object({ ...hostShape, notices: z.array(z.object(noticeShape)).max(16) }),
  z.object(modeShape),
  z.object(sizeShape),
  z.object(exitShape),
])

const readTabSchema = z.discriminatedUnion('type', [z.object(resizeShape)])

export type HostNotice = z.infer<typeof hostNoticeSchema>
export type HostFrame = z.infer<typeof hostFrameSchema>
export type HostTextFrame = z.infer<typeof hostTextFrameSchema>
export type TabTextFrame = z.infer<typeof tabTextFrameSchema>

/** One frame down to a tab: terminal bytes, or a text frame. */
export type TabDown =
  | { readonly kind: 'bytes'; readonly bytes: Uint8Array }
  | { readonly kind: 'text'; readonly frame: HostTextFrame }

/** A host's text frame, as sent: refused (throws) unless it is one this side knows, well formed. */
export function encodeHostFrame(frame: HostTextFrame): string {
  return JSON.stringify(hostTextFrameSchema.parse(frame))
}

export function encodeTabFrame(frame: TabTextFrame): string {
  return JSON.stringify(tabTextFrameSchema.parse(frame))
}

const known = <T>(schema: z.ZodType<T>, text: string, max: number): T | null => {
  if (text.length > max) return null
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = schema.safeParse(json)
  return parsed.success ? parsed.data : null
}

/**
 * A text frame from a host, without any field this side doesn't know (a newer minor's); null for
 * an unknown type or a malformed one (never throws).
 */
export function readHostFrame(text: string): HostTextFrame | null {
  return known<HostTextFrame>(readHostSchema, text, 1024 * 1024)
}

/** A text frame from a tab, as `readHostFrame`; also null for an oversized one. */
export function readTabFrame(text: string): TabTextFrame | null {
  return known<TabTextFrame>(readTabSchema, text, MAX_TAB_TEXT_FRAME)
}
