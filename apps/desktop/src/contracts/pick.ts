import { z } from 'zod'

// ── pick@1 ──
// One system dialog for files and folders, which a web page's own picker can't be. The page asks for
// the dialog and reads what the person picked in it. It never says or learns a path on the computer:
// a pick is an id, and a file in a picked folder is its path below that folder. Imports only zod.

/** The most files and folders one dialog hands over (one Send takes far fewer). */
export const PICK_ITEMS_MAX = 100
/** One more than a folder's listing holds, so the listing can say there are more. */
export const PICK_FILES_MAX = 1001
/** A file's bytes come in pieces of at most this. */
export const PICK_CHUNK_BYTES = 4 * 1024 * 1024

const pickIdSchema = z.string().min(1).max(64)
const pathSchema = z.string().min(1).max(4096)
const sizeSchema = z.number().int().min(0)

export const pickedItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('file'), name: z.string().min(1).max(1024), size: sizeSchema }),
  z.strictObject({
    kind: z.literal('folder'),
    name: z.string().min(1).max(1024),
    /** Paths below the folder. A hidden file or folder is named with size 0 and never read. */
    files: z.array(z.strictObject({ path: pathSchema, size: sizeSchema })).max(PICK_FILES_MAX),
    more: z.boolean(),
  }),
  /** Chosen, and it couldn't be read: gone meanwhile, or a folder with a part that can't be opened. */
  z.strictObject({
    kind: z.literal('unread'),
    name: z.string().min(1).max(1024),
    was: z.enum(['file', 'folder']),
  }),
])
export type PickedItem = z.infer<typeof pickedItemSchema>

export const pickedSchema = z.strictObject({
  id: pickIdSchema,
  items: z.array(pickedItemSchema).max(PICK_ITEMS_MAX),
})
export type Picked = z.infer<typeof pickedSchema>

export const pickReadArgsSchema = z.strictObject({
  id: pickIdSchema,
  item: z.number().int().min(0).max(PICK_ITEMS_MAX),
  /** Which file of a picked folder; left out for a picked file. */
  path: pathSchema.exactOptional(),
  offset: sizeSchema,
})
export type PickRead = z.infer<typeof pickReadArgsSchema>
export const pickDoneArgsSchema = z.strictObject({ id: pickIdSchema })
export const pickBytesSchema = z.custom<Uint8Array>(
  (v) => v instanceof Uint8Array && v.byteLength <= PICK_CHUNK_BYTES,
  'bytes expected',
)

/**
 * 'pick@1', only where one dialog can take both (macOS), so a page tests for `pick` itself.
 * `choose` answers null when the person closed the dialog and rejects `busy` while one is open;
 * `read` answers a file's bytes from `offset`, none past its end; `done` lets the pick go.
 */
export interface PickApi {
  choose(): Promise<Picked | null>
  read(o: PickRead): Promise<Uint8Array>
  done(id: string): Promise<void>
}
