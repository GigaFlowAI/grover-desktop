import { z } from 'zod'
import { canvasPath } from '../canvas-folder'
import type { JsonValue } from '../json'

// the `folder.read` capability. The
// desktop lets the server read the working folder of an agent session running on this computer, so
// a session its host shared can be served as a canvas. Read-only: list the folder, read one file.
// Every name here is a held-path method: the server's own path calls it with `tools/call`; the
// device never lists it in `tools/list` and no allow-list may name one, so no model can call it.
// The `*Schema` names are strict (what each side sends); `readFolderAnswer` is the server's
// tolerant read of an answer.

/** the methods, in the order the design lists them. */
export const FOLDER_METHODS = ['folder_list', 'folder_read'] as const
export type FolderMethod = (typeof FOLDER_METHODS)[number]

/** the bounds every call keeps, on the device and again on the server. */
export const FOLDER_LIMITS = {
  /** Entries a listing holds; past it the answer says `truncated`. */
  entries: 2000,
  /** Folder levels a listing walks below the session folder. */
  depth: 16,
  /** The longest path, in characters. */
  pathChars: 300,
  /** The most bytes one read answers (base64 on the wire stays under the socket's 2 MB frame). */
  readBytes: 1024 * 1024,
  /** How long the device works on one call before it answers `timeout`. */
  deadlineMs: 10_000,
} as const

/** Why a folder call answered nothing. */
export const FOLDER_FAILURE_CODES = [
  'no_folder', // no live session with that id on this computer (ended, another account's, never)
  'not_found', // no readable file at that path inside the folder
  'too_big', // the file is larger than the read's `maxBytes`
  'busy', // the device's call limit is reached: ask again
  'timeout',
  'invalid',
  'failed',
] as const
export type FolderFailureCode = (typeof FOLDER_FAILURE_CODES)[number]

/** The server's id of an agent session (`as_<uuid>`): ids only, no secret, no address. */
export const folderSessionSchema = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)

/**
 * a path inside the session's `canvas/` folder, in its
 * one spelling (`a/b.txt`), or null: the one rule every host keeps, `canvasPath`. Both sides apply
 * it: the device to what it lists and reads, the server to what it asks for.
 */
export const folderPath = canvasPath

const pathSchema = z
  .string()
  .max(FOLDER_LIMITS.pathChars)
  .refine((p) => folderPath(p) === p, { message: 'a path inside the session folder' })

const entryShape = {
  path: pathSchema,
  kind: z.enum(['file', 'dir', 'link', 'other']),
  /** Bytes, for a file; null for anything else. */
  size: z.number().int().min(0).nullable(),
}
/** one listed entry. A symlink is `link`, never followed; a device file or socket `other`. */
export const folderEntrySchema = z.strictObject(entryShape)
export type FolderEntry = z.infer<typeof folderEntrySchema>

/** each method's arguments (strict: what the server sends). */
export const FOLDER_INPUTS = {
  folder_list: z.strictObject({ session: folderSessionSchema }),
  folder_read: z.strictObject({
    session: folderSessionSchema,
    path: pathSchema,
    maxBytes: z.number().int().min(1).max(FOLDER_LIMITS.readBytes),
    /**
     * a read that serves the canvas app: the folder's `.gitignore` is the app's choice, so
     * it is not applied; `folderPath` (no dot name, no `node_modules`) and every symlink check are.
     * Files never asks for it. A 1.5 desktop built before it answers `invalid`, and the API
     * asks again without it.
     */
    serve: z.literal(true).optional(),
  }),
} as const satisfies Record<FolderMethod, z.ZodType>

/** each method's answer (strict: what the desktop sends, as the result's JSON text). */
const readShape = {
  size: z.number().int().min(0).max(FOLDER_LIMITS.readBytes),
  /** The file's bytes, base64. */
  data: z
    .string()
    .max(Math.ceil(FOLDER_LIMITS.readBytes / 3) * 4)
    .regex(/^[A-Za-z0-9+/]*={0,2}$/),
}
export const FOLDER_ANSWERS = {
  folder_list: z.strictObject({
    entries: z.array(folderEntrySchema).max(FOLDER_LIMITS.entries),
    truncated: z.boolean(),
  }),
  folder_read: z.strictObject(readShape),
} as const satisfies Record<FolderMethod, z.ZodType>

/** The server's read of each answer: the same bounds, unknown fields stripped. */
const FOLDER_ANSWERS_READ = {
  folder_list: z.object({
    entries: z.array(z.object(entryShape)).max(FOLDER_LIMITS.entries),
    truncated: z.boolean(),
  }),
  folder_read: z.object(readShape),
} as const satisfies Record<FolderMethod, z.ZodType>
export type FolderAnswer<M extends FolderMethod> = z.infer<(typeof FOLDER_ANSWERS)[M]>

/** A refused folder call: the code only (never a path or a byte of the folder). */
export const folderFailureSchema = z.strictObject({ code: z.enum(FOLDER_FAILURE_CODES) })
export type FolderFailure = z.infer<typeof folderFailureSchema>

export function isFolderMethod(name: string): name is FolderMethod {
  return (FOLDER_METHODS as readonly string[]).includes(name)
}

/**
 * The `tools/call` result a folder method answers, as MCP carries it: the answer (or the failure)
 * as JSON in the one text block, `isError` on a failure. The desktop builds it with this.
 */
export function folderResult(
  value: FolderAnswer<FolderMethod> | FolderFailure,
  failed = false,
): { content: { type: 'text'; text: string }[]; isError?: true } {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    ...(failed ? { isError: true as const } : {}),
  }
}

export type FolderRead<M extends FolderMethod> =
  | { readonly ok: true; readonly value: FolderAnswer<M> }
  | { readonly ok: false; readonly code: FolderFailureCode | 'unreadable' }

const resultShape = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })).min(1),
  isError: z.boolean().optional(),
})

/**
 * a folder method's `tools/call` result as the server reads it: the answer checked against
 * the answer's shape and bounds (so every listed path passed `folderPath`), unknown fields stripped,
 * an unknown failure code as `failed`, anything else `unreadable`. Never throws.
 */
export function readFolderAnswer<M extends FolderMethod>(
  method: M,
  result: JsonValue,
): FolderRead<M> {
  try {
    const r = resultShape.safeParse(result)
    if (!r.success) return { ok: false, code: 'unreadable' }
    const text = r.data.content[0]?.text
    if (typeof text !== 'string') return { ok: false, code: 'unreadable' }
    const json: unknown = JSON.parse(text)
    if (r.data.isError) {
      const f = z.object({ code: z.string() }).safeParse(json)
      if (!f.success) return { ok: false, code: 'unreadable' }
      const code = (FOLDER_FAILURE_CODES as readonly string[]).includes(f.data.code)
        ? (f.data.code as FolderFailureCode)
        : 'failed'
      return { ok: false, code }
    }
    const v = (FOLDER_ANSWERS_READ[method] as z.ZodType).safeParse(json)
    return v.success
      ? { ok: true, value: v.data as FolderAnswer<M> }
      : { ok: false, code: 'unreadable' }
  } catch {
    return { ok: false, code: 'unreadable' }
  }
}
