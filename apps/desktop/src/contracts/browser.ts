import { z } from 'zod'
import type { Rect, Unsubscribe } from './bridge'
import { canvasThreadIdSchema } from './canvas-address'

// the shapes of `browser@1` (bridge 1.6.0), the tabs a
// person opens in a group chat's strip. Its channels are declared with the others in `bridge.ts`
// (`BRIDGE_CHANNELS`), which re-exports this file. Imports only zod and its siblings.

/** a person's browser tab, `btab-<uuid>`: never a `TabsPort` id, so the device channel can't name it. */
export const browserTabIdSchema = z
  .string()
  .max(100)
  .regex(/^btab-[0-9a-f-]{8,}$/i)
export type BrowserTabId = z.infer<typeof browserTabIdSchema>

/**
 * the last download a tab saved, for the "Saved to Downloads" note. The file
 * name only, never the path (the person's home folder is private), and when it was saved (epoch
 * ms) so the page can fade the note out. Absent until a download is saved.
 */
export const downloadNoteSchema = z.strictObject({
  name: z.string().min(1).max(200),
  at: z.number().int().nonnegative(),
})
export type DownloadNote = z.infer<typeof downloadNoteSchema>

/** `url` is the full URL and crosses only this local bridge, to the main view. */
export const browserTabSchema = z.strictObject({
  id: browserTabIdSchema,
  threadId: canvasThreadIdSchema,
  title: z.string().max(300),
  url: z.string().max(2000),
  loading: z.boolean(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  private: z.boolean(),
  sleeping: z.boolean(),
  shown: z.boolean(),
  download: downloadNoteSchema.exactOptional(),
})
export type BrowserTab = z.infer<typeof browserTabSchema>

export const browserOpenSchema = z.strictObject({
  threadId: canvasThreadIdSchema,
  url: z.string().min(1).max(2000),
  private: z.boolean().exactOptional(),
})
export type BrowserOpen = z.infer<typeof browserOpenSchema>

/** what a change pushes: one chat's whole list (the main view keeps the open chat's). */
export const browserChangedSchema = z.strictObject({
  threadId: canvasThreadIdSchema,
  tabs: z.array(browserTabSchema),
})
export type BrowserChanged = z.infer<typeof browserChangedSchema>

/**
 * 'browser@1', the tabs a person opens in a chat's
 * strip. Outside `tabs@1` and the cloud's device channel, with no CDP. `open` and
 * `navigate` take http(s) only (a bare host gets `https://`), else answer `invalid`; at the
 * cap with nothing that can sleep they answer `busy`. `show` wakes a sleeping tab
 * and lays it over the rect the page reserved; `hide` takes it away; `close` ends it and a
 * Private tab's partition is wiped.
 */
export interface BrowserApi {
  list(threadId: string): Promise<BrowserTab[]>
  open(o: BrowserOpen): Promise<{ id: BrowserTabId }>
  navigate(id: BrowserTabId, url: string): Promise<void>
  back(id: BrowserTabId): Promise<void>
  forward(id: BrowserTabId): Promise<void>
  reload(id: BrowserTabId): Promise<void>
  stop(id: BrowserTabId): Promise<void>
  show(id: BrowserTabId, rect: Rect): Promise<void>
  hide(id: BrowserTabId): Promise<void>
  close(id: BrowserTabId): Promise<void>
  onChange(fn: (e: BrowserChanged) => void): Unsubscribe
}
