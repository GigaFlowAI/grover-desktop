import { z } from 'zod'
import type { JsonValue } from '../json'
import { fileLinkSchema } from './file-links'
import { folderSessionSchema } from './folder'

// the `canvas.inputs` capability (protocol 1.6). The server places an ask's chat files in an agent session's
// folder on this computer, as the API places them in a box: each at `inputs/<ask>/<name>` under the
// session's folder (`~/.grover/sessions/<id>/`), folders 0700 and files 0644, a HEIC turned into a
// JPEG, and the files of a deleted message (or a dropped ask) taken out. The desktop downloads each
// file itself through the presigned link the server hands it (`file-links.ts`), so the
// server never carries the bytes. A held-path method: the server's own path calls it with
// `tools/call`; the device never lists it and no allow-list may name one, so no model can call it.
// The `*Schema` names are strict (what each side sends); `readCanvasInputsAnswer` is the server's
// tolerant read of an answer.

/** the method. */
export const CANVAS_INPUTS_METHODS = ['canvas_inputs'] as const
export type CanvasInputsMethod = (typeof CANVAS_INPUTS_METHODS)[number]

/** the bounds every call keeps, on the device and again on the server. */
export const CANVAS_INPUTS_LIMITS = {
  /** Files one call places (an ask carries at most 10; a new computer gets a session's again). */
  place: 50,
  /** Files one call takes out. */
  remove: 500,
  /**
   * The most bytes one file has: a chat file's own limit. A desktop from
   * before it takes 50 MB and refuses the whole call, so the server sends the larger ones apart.
   */
  fileBytes: 100 * 1024 * 1024,
  /**
   * How long the device works on one call before it answers with what it placed: under the
   * device's 30 s call limit, so its answer always arrives.
   */
  deadlineMs: 25_000,
} as const

/** an ask's folder, `YYYYMMDD-HHMMSS-<4 hex>` (UTC). */
export const inputAskSchema = z.string().regex(/^[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/)

/** a file's cleaned name: no folder, no leading dot, at most 100 characters. */
export const inputNameSchema = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/)

const placeShape = z.strictObject({
  ask: inputAskSchema,
  name: inputNameSchema,
  /** The stored file's link and exact length (the original's, before any conversion). */
  file: fileLinkSchema.refine((f) => f.bytes <= CANVAS_INPUTS_LIMITS.fileBytes, {
    message: 'at most a chat file’s bytes',
  }),
  /** the stored file is turned into this type on the way (a HEIC into a JPEG). */
  convert: z.literal('jpeg').optional(),
})
const fileShape = z.strictObject({ ask: inputAskSchema, name: inputNameSchema })

/** what the server sends (strict). */
export const CANVAS_INPUTS_INPUTS = {
  canvas_inputs: z.strictObject({
    session: folderSessionSchema,
    place: z.array(placeShape).max(CANVAS_INPUTS_LIMITS.place),
    remove: z.array(fileShape).max(CANVAS_INPUTS_LIMITS.remove),
  }),
} as const satisfies Record<CanvasInputsMethod, z.ZodType>
export type CanvasInputsCall = z.infer<(typeof CANVAS_INPUTS_INPUTS)['canvas_inputs']>

/** One file named in an answer. */
export type InputFile = z.infer<typeof fileShape>

const answerShape = {
  /** The files now at `inputs/<ask>/<name>`, whole. */
  placed: z.array(fileShape).max(CANVAS_INPUTS_LIMITS.place),
  /** The files that are not (their link, the download or the conversion failed, or time ran out). */
  failed: z.array(fileShape).max(CANVAS_INPUTS_LIMITS.place),
  /** The files taken out (or already gone). */
  removed: z.array(fileShape).max(CANVAS_INPUTS_LIMITS.remove),
}
/** the desktop's answer (strict: what it sends, as the result's JSON text). */
export const CANVAS_INPUTS_ANSWERS = {
  canvas_inputs: z.strictObject(answerShape),
} as const satisfies Record<CanvasInputsMethod, z.ZodType>
export type CanvasInputsAnswer = z.infer<(typeof CANVAS_INPUTS_ANSWERS)['canvas_inputs']>

/** Why a call answered nothing at all. */
export const CANVAS_INPUTS_FAILURE_CODES = [
  'no_folder', // no live session with that id on this computer, or its `inputs/` is not a folder
  'busy',
  'timeout',
  'invalid',
  'failed',
] as const
export type CanvasInputsFailureCode = (typeof CANVAS_INPUTS_FAILURE_CODES)[number]

export function isCanvasInputsMethod(name: string): name is CanvasInputsMethod {
  return (CANVAS_INPUTS_METHODS as readonly string[]).includes(name)
}

/** The `tools/call` result the desktop answers with: the answer (or failure) as JSON text. */
export function canvasInputsResult(
  value: CanvasInputsAnswer | { readonly code: CanvasInputsFailureCode },
  failed = false,
): { content: { type: 'text'; text: string }[]; isError?: true } {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    ...(failed ? { isError: true as const } : {}),
  }
}

export type CanvasInputsRead =
  | { readonly ok: true; readonly value: CanvasInputsAnswer }
  | { readonly ok: false; readonly code: CanvasInputsFailureCode | 'unreadable' }

const resultShape = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).min(1),
  isError: z.boolean().optional(),
})
const answerRead = z.object({
  placed: z.array(z.object(fileShape.shape)).max(CANVAS_INPUTS_LIMITS.place),
  failed: z.array(z.object(fileShape.shape)).max(CANVAS_INPUTS_LIMITS.place),
  removed: z.array(z.object(fileShape.shape)).max(CANVAS_INPUTS_LIMITS.remove),
})

/**
 * a `canvas_inputs` result as the server reads it: checked against the answer's shape and
 * bounds, unknown fields stripped, an unknown failure code as `failed`, anything else
 * `unreadable`. Never throws.
 */
export function readCanvasInputsAnswer(result: JsonValue): CanvasInputsRead {
  try {
    const r = resultShape.safeParse(result)
    if (!r.success) return { ok: false, code: 'unreadable' }
    const text = r.data.content[0]?.text
    if (typeof text !== 'string') return { ok: false, code: 'unreadable' }
    const json: unknown = JSON.parse(text)
    if (r.data.isError) {
      const f = z.object({ code: z.string() }).safeParse(json)
      if (!f.success) return { ok: false, code: 'unreadable' }
      const code = (CANVAS_INPUTS_FAILURE_CODES as readonly string[]).includes(f.data.code)
        ? (f.data.code as CanvasInputsFailureCode)
        : 'failed'
      return { ok: false, code }
    }
    const v = answerRead.safeParse(json)
    return v.success ? { ok: true, value: v.data } : { ok: false, code: 'unreadable' }
  } catch {
    return { ok: false, code: 'unreadable' }
  }
}
