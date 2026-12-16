import { z } from 'zod'

// the desktop's copy of the one
// click protocol the web app and the API's page shim share. The desktop never imports a
// workspace package's code, so everything below the marker is a copy, held equal
// character for character by a spec outside this package (it skips when the desktop is gone). The canvas preload carries the page's `send` over IPC; main runs `hostAccepts` and answers
// the `ack`. Pure: zod only.

// ---- canvas protocol v1: the shared file and the desktop's copy are equal from here ----

/** the frozen version. A new field or kind is v2, sent only once every host accepts it. */
export const CANVAS_PROTOCOL_VERSION = 1

/** what one click may post, after trimming. */
export const CANVAS_WORDS_MAX = 280

/** at most 1 a second and 20 a minute, per host (one per mounted frame on the web). */
export const SEND_GAP_MS = 1_000
export const SEND_PER_MINUTE = 20

/** the shim gives up on an ack after this long and resolves false. */
export const ACK_WAIT_MS = 5_000

const messageId = z.string().min(1).max(32)

/** page to host. Strict: any other field, kind or version fails and is dropped. */
export const canvasSendSchema = z.strictObject({
  grover: z.literal('canvas'),
  v: z.literal(1),
  kind: z.literal('send'),
  id: messageId,
  words: z.string().max(CANVAS_WORDS_MAX * 2),
})
export type CanvasSendMessage = z.infer<typeof canvasSendSchema>

/** host to page. Only whether it posted, never why. */
export const canvasAckSchema = z.strictObject({
  grover: z.literal('canvas'),
  v: z.literal(1),
  kind: z.literal('ack'),
  id: messageId,
  ok: z.boolean(),
})
export type CanvasAckMessage = z.infer<typeof canvasAckSchema>

/** the ack a host answers the frame that asked. */
export const canvasAck = (id: string, ok: boolean): CanvasAckMessage => ({
  grover: 'canvas',
  v: 1,
  kind: 'ack',
  id,
  ok,
})

/** the words a click posts: trimmed, 1–280 characters; anything else is null. */
export function canvasWords(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const words = raw.trim()
  if (words.length < 1 || [...words].length > CANVAS_WORDS_MAX) return null
  return words
}

/** a host's send limit: true when one more send may go now (and counts it). */
export function sendLimit(now: () => number = Date.now): () => boolean {
  const times: number[] = []
  return () => {
    const t = now()
    while (times.length > 0 && t - (times[0] ?? 0) >= 60_000) times.shift()
    const last = times[times.length - 1]
    if (last !== undefined && t - last < SEND_GAP_MS) return false
    if (times.length >= SEND_PER_MINUTE) return false
    times.push(t)
    return true
  }
}

/** Why a host did not post. */
export type CanvasRefusal = 'not_canvas' | 'invalid' | 'no_click' | 'words' | 'other_chat' | 'flood'

/** post these words for this chat, or don't (and answer `ack`, or nothing when null). */
export type HostVerdict =
  | { readonly post: true; readonly id: string; readonly threadId: string; readonly words: string }
  | {
      readonly post: false
      readonly reason: CanvasRefusal
      readonly ack: CanvasAckMessage | null
    }

/**
 * the same checks on every host, in order. A message that is not from this host's own
 * canvas frame, or is not a v1 `send`, gets no answer at all (a forged message, or another
 * version). Then a real user activation, 1–280 characters, the open chat, and the
 * limit (last, so a refused send is not counted); each refusal answers `ok: false`.
 */
export function hostAccepts(o: {
  readonly raw: unknown
  /** The message came from this host's own canvas frame (web: source and origin; desktop: sender). */
  readonly fromCanvas: boolean
  /** A real user activation on the canvas (web: the app's activation and the frame focused). */
  readonly active: boolean
  /** The chat the canvas frame was opened for, and the chat open now. */
  readonly frameThread: string | null
  readonly openThread: string | null
  /** The host's `sendLimit`. */
  readonly allow: () => boolean
}): HostVerdict {
  if (!o.fromCanvas) return { post: false, reason: 'not_canvas', ack: null }
  const m = canvasSendSchema.safeParse(o.raw)
  if (!m.success) return { post: false, reason: 'invalid', ack: null }
  const no = (reason: CanvasRefusal): HostVerdict => ({
    post: false,
    reason,
    ack: canvasAck(m.data.id, false),
  })
  if (!o.active) return no('no_click')
  const words = canvasWords(m.data.words)
  if (words === null) return no('words')
  if (o.frameThread === null || o.frameThread !== o.openThread) return no('other_chat')
  if (!o.allow()) return no('flood')
  return { post: true, id: m.data.id, threadId: o.frameThread, words }
}

/** the log event a refusal writes (`canvas_send_invalid` for anything malformed). */
export const canvasRefusalEvent = (r: CanvasRefusal): string =>
  r === 'flood'
    ? 'canvas_send_flood'
    : r === 'invalid' || r === 'words'
      ? 'canvas_send_invalid'
      : r === 'no_click'
        ? 'canvas_send_no_click'
        : 'canvas_send_refused'
