import { z } from 'zod'
import { channelName } from './ipc'

// the group canvas tab's own allow rule. The canvas tab
// is not a view page: `view-address.ts` refuses Grover's own hosts and `http://localhost`, so the
// canvas gets this rule instead. A canvas tab may show exactly one chat's canvas, at the keyed
// serve address the API minted (`<grover origin>/api/v1/canvas/<threadId>/v/<n>?k=<key>`), and
// its page's only way out is `groverCanvas.send(words)`. Pure: zod and a sibling only.

/** A chat's id as the canvas address carries it. */
export const canvasThreadIdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/)

/** what one click may post, after trimming. */
export const CANVAS_WORDS_MAX = 280

const KEY = /^[A-Za-z0-9_.~-]{1,512}$/

/**
 * true only for `<origin>/api/v1/canvas/<threadId>/v/<n>?k=<key>` with this chat's id, a
 * version number from 1 and one key: no other query, no fragment, no credentials, no other origin.
 */
export function canvasAddress(url: string, groverOrigin: string, threadId: string): boolean {
  if (!canvasThreadIdSchema.safeParse(threadId).success) return false
  let u: URL
  let origin: string
  try {
    u = new URL(url)
    origin = new URL(groverOrigin).origin
  } catch {
    return false
  }
  if (origin === 'null' || u.origin !== origin) return false
  if (u.username || u.password || u.hash) return false
  const path = /^\/api\/v1\/canvas\/([^/]+)\/v\/([1-9][0-9]{0,8})$/.exec(u.pathname)
  if (!path || path[1] !== threadId) return false
  const keys = [...u.searchParams.keys()]
  if (keys.length !== 1 || keys[0] !== 'k') return false
  return KEY.test(u.searchParams.get('k') ?? '')
}

/**
 * whether the canvas tab's partition lets a request through: its canvas address, or the
 * page's own inline `data:`. Everything else (another site, another chat's canvas, Grover's own
 * routes, `blob:`, `ws:`, a file) is refused.
 */
export function canvasRequestAllowed(url: string, groverOrigin: string, threadId: string): boolean {
  if (/^data:/i.test(url)) return true
  return canvasAddress(url, groverOrigin, threadId)
}

/** the words a click posts: trimmed, 1–280 characters; anything else is null. */
export function canvasWords(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const words = raw.trim()
  if (words.length < 1 || [...words].length > CANVAS_WORDS_MAX) return null
  return words
}

/** the canvas page's one channel, from its preload to the main process. */
export const CANVAS_PAGE_SEND = channelName('canvaspage', 'send', 1)
export const canvasPageSendSchema = z.strictObject({
  words: z
    .string()
    .min(1)
    .max(CANVAS_WORDS_MAX * 2),
})

/** the preload's argument naming the chat (`--grover-canvas=<threadId>`). */
export const CANVAS_ARG = 'grover-canvas'
