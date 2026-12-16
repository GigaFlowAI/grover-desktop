import type { ViewInputEvent } from '@grover/device-protocol'
import { z } from 'zod'
import { tabIdSchema, tabViewSchema, type Rect, type TabId, type TabView } from './bridge'

// the tabs
// port, implemented by real Chromium views over CDP (src/main/tabs). The shell places views for
// the web app (`show`, `hide`, `list`); the device channel answers the cloud's tools with `open`,
// `act`, `snapshot`, `capture`, `close` and forwards `events`. Imports only zod (and its siblings).

/** at most this many live tab views; the next `open` is `busy`. */
export const MAX_LIVE_TABS = 8
/** a tab with no step for this long is closed and reported `failed` (`idle`). */
export const TAB_IDLE_MS = 30 * 60_000

/** `default` is the host's profile (`persist:grover-tabs-me`); `ephemeral` is in memory. */
export const tabProfileSchema = z.enum(['default', 'ephemeral'])

/**
 * `tab_open { title, url, profile? }`. Only http(s) opens (never file:, javascript:);
 * `about:blank` is the empty page (a view page opened with no address).
 */
export const tabOpenInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  url: z
    .string()
    .max(2000)
    .refine((u) => u === 'about:blank' || /^https?:\/\/[^\s/]+\S*$/i.test(u), 'an http(s) URL'),
  profile: tabProfileSchema.exactOptional(),
})
export type TabOpenInput = z.infer<typeof tabOpenInputSchema>

/**
 * how Grover's view opens a page, never a tool's input (so no
 * model can choose it). `partition` is the view session's own (`persist:grover-tabs-me`, or one
 * in-memory partition shared by the session's pages); `view` marks a view page: its redirects and
 * sub-resources are held to the address rule with `blocked`, and its downloads and file choosers
 * are refused.
 */
export interface TabOpenOptions {
  readonly partition?: string
  readonly view?: {
    readonly blocked: readonly string[]
    /** Told the new tab's id before any event about it, so the page is never taken for a work tab. */
    readonly onCreated?: (id: TabId) => void
  }
}

/** Why a port call did not do what was asked. `stale_ref`: no input was sent. */
export const tabFailureCodeSchema = z.enum([
  'stale_ref',
  'not_found',
  'busy',
  'timeout',
  'debugger_detached',
  'pane_crashed',
  'invalid',
  // a view page refused an address or a download.
  'refused_address',
  'download_refused',
])
export type TabFailureCode = z.infer<typeof tabFailureCodeSchema>
export const tabFailureSchema = z.strictObject({
  ok: z.literal(false),
  code: tabFailureCodeSchema,
  message: z.string().max(300).exactOptional(),
})
export type TabFailure = z.infer<typeof tabFailureSchema>

export const tabOpenedSchema = z.union([
  z.strictObject({ ok: z.literal(true), id: tabIdSchema }),
  tabFailureSchema,
])
export type TabOpened = z.infer<typeof tabOpenedSchema>

/** An element ref from the last `snapshot` of that tab; a ref from an older one is `stale_ref`. */
export const refSchema = z.string().regex(/^e[0-9]{1,6}$/)
export type Ref = z.infer<typeof refSchema>

/**
 * what the tools do to a page. `read` and `wait_for` change nothing; `click`,
 * `type`, `select` and `press` are the acts (each settles with one proof, taken by phase
 * 4's capture around the call). There is no `evaluate`.
 */
export const tabActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('navigate'), url: tabOpenInputSchema.shape.url }),
  z.strictObject({ type: z.literal('history'), step: z.enum(['back', 'forward', 'reload']) }),
  z.strictObject({ type: z.literal('read'), ref: refSchema.exactOptional() }),
  z.strictObject({
    type: z.literal('scroll'),
    to: z.enum(['up', 'down', 'top', 'bottom']),
    ref: refSchema.exactOptional(),
  }),
  z
    .strictObject({
      type: z.literal('wait_for'),
      text: z.string().max(200).exactOptional(),
      ref: refSchema.exactOptional(),
      url: z.string().max(2000).exactOptional(),
      timeoutMs: z.number().int().min(1).max(30_000).exactOptional(),
    })
    .refine(
      (a) => [a.text, a.ref, a.url].filter((v) => v !== undefined).length === 1,
      'one of text, ref or url',
    ),
  z.strictObject({ type: z.literal('click'), ref: refSchema }),
  z.strictObject({
    type: z.literal('type'),
    ref: refSchema,
    text: z.string().max(5000),
    submit: z.boolean().exactOptional(),
  }),
  z.strictObject({ type: z.literal('select'), ref: refSchema, value: z.string().max(500) }),
  z.strictObject({ type: z.literal('press'), key: z.string().min(1).max(40) }),
])
export type TabAction = z.infer<typeof tabActionSchema>
export type TabActionType = TabAction['type']

/** the acts, the only actions that carry proof. */
export const ACT_TYPES: readonly TabActionType[] = ['click', 'type', 'select', 'press']
export const isAct = (a: TabAction): boolean => ACT_TYPES.includes(a.type)

/** `data` is already masked (`•••` for a password or card field and what was typed in it). */
export const actResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    url: z.string().max(2000),
    title: z.string().max(300),
    data: z.string().max(200_000).exactOptional(),
  }),
  tabFailureSchema,
])
export type ActResult = z.infer<typeof actResultSchema>

/** `snapshot`: accessibility lines, `- role "name" [ref=e12]`; it replaces the tab's refs. */
export const snapshotResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    url: z.string().max(2000),
    title: z.string().max(300),
    lines: z.array(z.string().max(500)).max(5000),
  }),
  tabFailureSchema,
])
export type SnapshotResult = z.infer<typeof snapshotResultSchema>

/**
 * a JPEG of the page, taken after an isolated-world style has blanked the
 * password and `cc-*` fields. `maxBytes` makes the port step the quality down.
 * With `ref`, `landmark` holds the accessibility lines of that element's nearest landmark.
 */
export const captureOptionsSchema = z.strictObject({
  quality: z.number().int().min(1).max(100),
  maxWidth: z.number().int().min(16).max(4000),
  maxBytes: z.number().int().min(1000).max(2_000_000),
  ref: refSchema.exactOptional(),
})
export type CaptureOptions = z.infer<typeof captureOptionsSchema>
export const captureResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    url: z.string().max(2000),
    title: z.string().max(300),
    /** base64 of the JPEG */
    jpeg: z.string(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    bytes: z.number().int().positive(),
    landmark: z.array(z.string().max(500)).max(500).exactOptional(),
  }),
  tabFailureSchema,
])
export type CaptureResult = z.infer<typeof captureResultSchema>

/** why a tab went away without the cloud asking. */
export const tabFailReasonSchema = z.enum(['pane_crashed', 'idle', 'debugger_detached'])
export type TabFailReason = z.infer<typeof tabFailReasonSchema>

export const tabEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('changed'), tab: tabViewSchema }),
  z.strictObject({ type: z.literal('closed'), id: tabIdSchema }),
  z.strictObject({ type: z.literal('failed'), id: tabIdSchema, reason: tabFailReasonSchema }),
])
export type TabEvent = z.infer<typeof tabEventSchema>

/**
 * a tab is created only by the cloud agent (`open`, through the device channel). `show` adds
 * the view above the main view at `rect` (one shown at a time); `hide` removes it, the page keeps
 * running. Every call on an unknown id answers `not_found`, and so does a tab closed for `idle`.
 * `tab_finish` (done or failed, with a summary) is the cloud's own state: the device channel reports it
 * and the API stores it; the port has no finished state. src/main/tabs implements it;
 * `fakeTabs` (src/fakes) is the in-memory one.
 */
export interface TabsPort {
  open(input: TabOpenInput, options?: TabOpenOptions): Promise<TabOpened>
  list(): Promise<TabView[]>
  show(id: TabId, rect: Rect): Promise<TabFailure | { ok: true }>
  hide(id: TabId): Promise<TabFailure | { ok: true }>
  close(id: TabId): Promise<TabFailure | { ok: true }>
  act(id: TabId, action: TabAction): Promise<ActResult>
  snapshot(id: TabId): Promise<SnapshotResult>
  capture(id: TabId, options: CaptureOptions): Promise<CaptureResult>
  /**
   * the person's own input to a view page, as the port's `ViewInput` (pointer
   * as 0–1 fractions of the page's viewport, a key, or text), through CDP `Input.*`.
   */
  input(id: TabId, event: ViewInputEvent): Promise<TabFailure | { ok: true }>
  /** Every change, close and failure, in order; returns what stops listening. */
  events(listener: (event: TabEvent) => void): () => void
  /**
   * the person's own click, key or scroll in the tab shown now (never while a
   * step runs on it), each time; the id only. The shell rate-limits it for the bridge.
   */
  onInput(listener: (id: TabId) => void): () => void
  /** a page of Grover's view, not a work tab (the bridge lists work tabs only). */
  isViewPage(id: TabId): boolean
}
