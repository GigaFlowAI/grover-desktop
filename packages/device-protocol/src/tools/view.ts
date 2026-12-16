import { z } from 'zod'
import type { JsonValue } from '../json'

// the `browser.view`
// capability. The desktop hosts Grover's view: a session of pages the person watches and Grover
// reads, acting only through a plan the person confirmed. Every name here is a held-path method:
// Grover's own view host calls it with `tools/call`; the device never lists it in `tools/list`,
// and no allow-list may name it, so a model can never call one as a connector tool.
// View pages are not work tabs: the desktop keeps them apart, sends no `tab` or `step` notice for
// them, and the work-tab tools never reach them. A view page's frames are the tabs'
// frame notice and ask (`notifications/grover/frame`, `grover/frames`, protocol 1.2), keyed by
// the page's id. The `*Schema` names are strict (what each side sends); `readViewAnswer` is the
// server's tolerant read of an answer.

/** the view host's methods, in the order of the port's mapping table. */
export const VIEW_METHODS = [
  'view_session_open',
  'view_session_close',
  'view_sessions',
  'view_page_open',
  'view_page_close',
  'view_pages',
  'view_navigate',
  'view_snapshot',
  'view_act_plan',
  'view_input',
  'view_profile_state',
] as const
export type ViewMethod = (typeof VIEW_METHODS)[number]

/** Why a view call did not do what was asked; the port's own codes plus `invalid`. */
export const VIEW_FAILURE_CODES = [
  'busy',
  'no_pane',
  'no_page',
  'too_many_pages',
  'refused_address',
  'download_refused',
  'stale_ref',
  'masked_field',
  'timeout',
  'invalid',
] as const
export type ViewFailureCode = (typeof VIEW_FAILURE_CODES)[number]

/** at most four pages a session. */
export const VIEW_PAGES_MAX = 4
/** a snapshot is at most 300 lines and 20 KB of text. */
export const VIEW_SNAPSHOT_LIMITS = { lines: 300, textBytes: 20_000 } as const
/** a plan is at most 8 acts. */
export const VIEW_PLAN_MAX = 8
/** the longest text event. */
export const VIEW_TEXT_MAX = 2000
/** a viewport's bounds, in CSS pixels. */
export const VIEW_VIEWPORT = { min: 320, max: 1920 } as const

/** The API's id of a session on the device: ids only, no secret, no address. */
export const viewSessionKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)
/** The device's id of a view page (its tab id). */
export const viewPageKeySchema = z.string().min(1).max(100)
/** `me` is the person's own sign-ins on this computer; `ephemeral` is in memory. */
export const VIEW_PROFILES = ['me', 'ephemeral'] as const
export type ViewProfile = (typeof VIEW_PROFILES)[number]

const url = z.string().max(2000)
const size = z.number().int().min(VIEW_VIEWPORT.min).max(VIEW_VIEWPORT.max)
const session = { session: viewSessionKeySchema }
const page = { session: viewSessionKeySchema, page: viewPageKeySchema }

/** one page, as the port says it: origin and path only. */
export const viewPageAnswerSchema = z.strictObject({
  id: viewPageKeySchema,
  title: z.string().max(300),
  url,
})
export type ViewPageAnswer = z.infer<typeof viewPageAnswerSchema>

/** one snapshot line; a masked field has no value. */
export const viewLineSchema = z.strictObject({
  ref: z.string().regex(/^e[0-9]{1,6}$/),
  role: z.string().max(60),
  name: z.string().max(500),
  href: url.exactOptional(),
  value: z.string().max(2000).exactOptional(),
})
/** a page's snapshot and the hash a plan is bound to. */
export const viewSnapshotAnswerSchema = z.strictObject({
  title: z.string().max(300),
  url,
  lines: z.array(viewLineSchema).max(VIEW_SNAPSHOT_LIMITS.lines),
  hash: z.string().min(1).max(128),
})
export type ViewSnapshotAnswer = z.infer<typeof viewSnapshotAnswerSchema>

/** one act of a plan (the port's `ViewPlan`). */
export const viewPlanActSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('click'), ref: z.string().min(1).max(10) }),
  z.strictObject({
    kind: z.literal('type'),
    ref: z.string().min(1).max(10),
    text: z.string().max(VIEW_TEXT_MAX),
  }),
  z.strictObject({
    kind: z.literal('select'),
    ref: z.string().min(1).max(10),
    value: z.string().max(500),
  }),
  z.strictObject({ kind: z.literal('press'), key: z.string().min(1).max(32) }),
])

const fraction = z.number().min(0).max(1)
/** the port's `ViewInput`, unchanged: pointer as 0–1 fractions, key, text. */
export const viewInputEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pointer'),
    action: z.enum(['down', 'up', 'move', 'wheel']),
    x: fraction,
    y: fraction,
    button: z.enum(['left', 'middle', 'right']),
    deltaX: z.number().min(-10_000).max(10_000),
    deltaY: z.number().min(-10_000).max(10_000),
  }),
  z.strictObject({
    kind: z.literal('key'),
    action: z.enum(['down', 'up']),
    key: z.string().min(1).max(32),
    code: z.string().min(1).max(32),
    modifiers: z.array(z.enum(['shift', 'ctrl', 'alt', 'meta'])).max(4),
  }),
  z.strictObject({ kind: z.literal('text'), text: z.string().min(1).max(VIEW_TEXT_MAX) }),
])
export type ViewInputEvent = z.infer<typeof viewInputEventSchema>

/** one site's cookies (an `ephemeral` session only; `me` answers none and keeps none). */
export const viewSiteStateSchema = z.strictObject({
  site: z.string().min(1).max(253),
  cookies: z.record(z.string().max(256), z.string().max(4096)),
})
export type ViewSiteState = z.infer<typeof viewSiteStateSchema>

/** each method's arguments (strict: what the API sends). */
export const VIEW_INPUTS = {
  view_session_open: z.strictObject({
    ...session,
    profile: z.enum(VIEW_PROFILES),
    viewport: z.strictObject({ width: size, height: size }),
    /** Grover's own hosts, refused with their subdomains. */
    blocked: z.array(z.string().min(1).max(253)).max(20),
  }),
  view_session_close: z.strictObject(session),
  view_sessions: z.strictObject({}),
  view_page_open: z.strictObject({ ...session, url: url.exactOptional() }),
  view_page_close: z.strictObject(page),
  view_pages: z.strictObject(session),
  view_navigate: z
    .strictObject({
      ...page,
      url: url.exactOptional(),
      history: z.enum(['back', 'forward', 'reload']).exactOptional(),
    })
    .refine((a) => (a.url === undefined) !== (a.history === undefined), 'a url or a history step'),
  view_snapshot: z.strictObject(page),
  view_act_plan: z.strictObject({
    ...page,
    snapshot: z.string().min(1).max(128),
    acts: z.array(viewPlanActSchema).min(1).max(VIEW_PLAN_MAX),
  }),
  view_input: z.strictObject({ ...page, input: viewInputEventSchema }),
  view_profile_state: z.strictObject({
    ...session,
    site: z.string().min(1).max(253),
    state: viewSiteStateSchema.exactOptional(),
  }),
} as const satisfies Record<ViewMethod, z.ZodType>

const ok = z.strictObject({ ok: z.literal(true) })

/** each method's answer (strict: what the desktop sends, as the result's JSON text). */
export const VIEW_ANSWERS = {
  view_session_open: z.strictObject({ session: viewSessionKeySchema }),
  view_session_close: ok,
  view_sessions: z.strictObject({ sessions: z.array(viewSessionKeySchema).max(64) }),
  view_page_open: viewPageAnswerSchema,
  view_page_close: ok,
  view_pages: z.strictObject({ pages: z.array(viewPageAnswerSchema).max(VIEW_PAGES_MAX) }),
  view_navigate: viewPageAnswerSchema,
  view_snapshot: viewSnapshotAnswerSchema,
  view_act_plan: z.strictObject({
    done: z.number().int().min(0).max(VIEW_PLAN_MAX),
    snapshot: viewSnapshotAnswerSchema,
  }),
  view_input: ok,
  view_profile_state: viewSiteStateSchema,
} as const satisfies Record<ViewMethod, z.ZodType>
export type ViewAnswer<M extends ViewMethod> = z.infer<(typeof VIEW_ANSWERS)[M]>

/** A refused view call: the code, and a short message for logs (never page content). */
export const viewFailureSchema = z.strictObject({
  code: z.enum(VIEW_FAILURE_CODES),
  message: z.string().max(300).exactOptional(),
})
export type ViewFailure = z.infer<typeof viewFailureSchema>

export function isViewMethod(name: string): name is ViewMethod {
  return (VIEW_METHODS as readonly string[]).includes(name)
}

/**
 * The `tools/call` result a view method answers, as MCP carries it: the answer (or the failure)
 * as JSON in the one text block, `isError` on a failure. Strict: the desktop builds it with this.
 */
export function viewResult(
  value: ViewAnswer<ViewMethod> | ViewFailure,
  failed = false,
): { content: { type: 'text'; text: string }[]; isError?: true } {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    ...(failed ? { isError: true as const } : {}),
  }
}

export type ViewRead<M extends ViewMethod> =
  | { readonly ok: true; readonly value: ViewAnswer<M> }
  | { readonly ok: false; readonly code: ViewFailureCode | 'unreadable' }

/**
 * a view method's `tools/call` answer as the server reads it. Unknown fields are
 * stripped from the answer; an unknown failure code is `invalid`; a result that doesn't parse is
 * `unreadable` (the caller treats it as a call that may have run). Never throws.
 */
export function readViewAnswer<M extends ViewMethod>(method: M, result: JsonValue): ViewRead<M> {
  try {
    const r = z
      .object({
        content: z.array(z.object({ type: z.string(), text: z.string().optional() })).min(1),
        isError: z.boolean().optional(),
      })
      .safeParse(result)
    if (!r.success) return { ok: false, code: 'unreadable' }
    const text = r.data.content[0]?.text
    if (typeof text !== 'string') return { ok: false, code: 'unreadable' }
    const json: unknown = JSON.parse(text)
    if (r.data.isError) {
      const f = z.object({ code: z.string() }).safeParse(json)
      if (!f.success) return { ok: false, code: 'unreadable' }
      const code = (VIEW_FAILURE_CODES as readonly string[]).includes(f.data.code)
        ? (f.data.code as ViewFailureCode)
        : 'invalid'
      return { ok: false, code }
    }
    const tolerant = toTolerant(VIEW_ANSWERS[method])
    const v = tolerant.safeParse(json)
    return v.success
      ? { ok: true, value: v.data as ViewAnswer<M> }
      : { ok: false, code: 'unreadable' }
  } catch {
    return { ok: false, code: 'unreadable' }
  }
}

/** A strict schema read tolerantly: the same shape, unknown keys stripped at every level. */
function toTolerant(s: z.ZodType): z.ZodType {
  const def = (s as unknown as { _zod: { def: Record<string, unknown> & { type: string } } })._zod
    .def
  if (def.type === 'object') {
    const shape: Record<string, z.ZodType> = {}
    for (const [k, v] of Object.entries(def['shape'] as Record<string, z.ZodType>))
      shape[k] = toTolerant(v)
    return z.object(shape)
  }
  if (def.type === 'array') return z.array(toTolerant(def['element'] as z.ZodType))
  if (def.type === 'optional') return toTolerant(def['innerType'] as z.ZodType).optional()
  return s
}
