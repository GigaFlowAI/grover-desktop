import { z } from 'zod'

type Unsubscribe = () => void

// ── session@1 ──
// The owner's tab talks to its LocalHost session over IPC, never through the API. The shapes
// mirror SessionHost@1 and its tab protocol (`@grover/agent-session`), which this folder may not
// import; `bridge-session.rules.spec.ts` holds them to it.

/** A session's id on this computer, and an attachment's (one tab's view of it). */
export const sessionIdSchema = z.string().min(1).max(100)
export const attachmentIdSchema = z.string().min(1).max(100)
/** The tab protocol's bounds. */
export const SESSION_COLS = { min: 10, max: 500 } as const
export const SESSION_ROWS = { min: 5, max: 200 } as const
/** The most bytes one `input` call carries (a longer paste is sent in parts). */
export const SESSION_INPUT_MAX = 64 * 1024
/** The workspace seed: at most this many files, each at most this many characters. */
export const SESSION_SEED_FILES = 64
export const SESSION_SEED_CHARS = 4 * 1024 * 1024
/** A Grover account id, as the signed-in page knows it. */
export const sessionAccountSchema = z.string().min(1).max(100)

const sessionCols = z.number().int().min(SESSION_COLS.min).max(SESSION_COLS.max)
const sessionRows = z.number().int().min(SESSION_ROWS.min).max(SESSION_ROWS.max)
export const sessionSizeSchema = z.strictObject({ cols: sessionCols, rows: sessionRows })
export type SessionSize = z.infer<typeof sessionSizeSchema>

/**
 * What Start sends: the adapter's id as the person picked it, the chat, the seed and the size. No
 * prompt text crosses the bridge: the host renders the agent's instructions from the chat itself;
 * until it does, a session starts with none.
 */
export const sessionStartSchema = z.strictObject({
  agent: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/),
  chat: z.strictObject({ id: z.string().min(1).max(100), name: z.string().max(300) }),
  seed: z.strictObject({
    chatId: z.string().min(1).max(100),
    version: z.number().int().min(0),
    files: z
      .array(
        z.strictObject({
          path: z.string().min(1).max(300),
          text: z.string().max(SESSION_SEED_CHARS),
        }),
      )
      .max(SESSION_SEED_FILES),
  }),
  size: sessionSizeSchema,
  /** Grover's MCP endpoint: on the app's own origin, or refused. */
  mcpUrl: z.string().min(1).max(2000),
})
export type SessionStart = z.infer<typeof sessionStartSchema>

export const sessionNoticeSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
  text: z.string().min(1).max(80),
})
/** The `host` frame's data: what "runs on:" says, whether input crosses the relay, the chips. */
export const sessionHostSchema = z.strictObject({
  kind: z.enum(['local', 'sandbox']),
  label: z.string().min(1).max(80),
  remoteInput: z.boolean(),
  notices: z.array(sessionNoticeSchema).max(16),
})
export type SessionHostInfo = z.infer<typeof sessionHostSchema>

/** Why a start was refused (SessionHost@1's start refusals). */
export const SESSION_START_REFUSALS = [
  'unknown-agent',
  'not-eligible',
  'busy',
  'needs-key',
] as const
export const sessionStartedSchema = z.union([
  z.strictObject({ ok: z.literal(true), sessionId: sessionIdSchema, host: sessionHostSchema }),
  z.strictObject({ ok: z.literal(false), why: z.enum(SESSION_START_REFUSALS) }),
])
export type SessionStarted = z.infer<typeof sessionStartedSchema>

export const sessionStateSchema = z.strictObject({
  shared: z.boolean(),
  paused: z.boolean(),
  nudges: z.boolean(),
  ended: z.boolean(),
})
export type SessionState = z.infer<typeof sessionStateSchema>

/** What `listAdapters` knows of a person's sign-in to an agent; `unknown` whenever it can't tell. */
export const SESSION_SIGN_IN = ['signed_in', 'signed_out', 'unknown'] as const
/** The most adapters one `listAdapters` answer names. */
export const SESSION_ADAPTERS_MAX = 32
/**
 * a Start-surface degrade chip from the adapter's missing capabilities (its key is
 * the fallback's, its text the chip), and the host kinds it greys the agent on.
 */
export const sessionAdapterBlockSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9-]{0,40}$/),
  text: z.string().min(1).max(80),
  hosts: z.array(z.enum(['local', 'sandbox'])).min(1),
})
/**
 * one registered adapter as this computer sees it, read locally (its own
 * version print, nothing started, no network): its label, whether a usable version is installed
 * (`version` when one was read), and the sign-in, `unknown` when the adapter can't tell. `blocked`
 * (additive, absent when none) carries the Start chips that grey it.
 */
export const sessionAdapterSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/),
  label: z.string().min(1).max(40),
  installed: z.boolean(),
  version: z.string().min(1).max(40).exactOptional(),
  signIn: z.enum(SESSION_SIGN_IN),
  blocked: z.array(sessionAdapterBlockSchema).max(8).exactOptional(),
})
export type SessionAdapter = z.infer<typeof sessionAdapterSchema>
export const sessionAdaptersSchema = z.array(sessionAdapterSchema).max(SESSION_ADAPTERS_MAX)

/** The most messages or clicks one nudge counts (counts only, never text). */
export const SESSION_NUDGE_COUNT_MAX = 10_000
const nudgeCount = z.number().int().min(0).max(SESSION_NUDGE_COUNT_MAX)
export const sessionNudgeSchema = z.strictObject({
  sessionId: sessionIdSchema,
  messages: nudgeCount,
  clicks: nudgeCount,
})
/** A replay's serialized screen and scrollback: SessionHost@1's 4 MB cap. */
export const SESSION_REPLAY_MAX = 4 * 1024 * 1024
export const sessionReplaySchema = z.strictObject({
  serialized: z.string().max(SESSION_REPLAY_MAX),
})
export type SessionReplay = z.infer<typeof sessionReplaySchema>

const sessionBytes = z
  .instanceof(Uint8Array)
  .refine((b) => b.byteLength <= SESSION_INPUT_MAX, 'too many bytes')
export const sessionArgsSchema = z.strictObject({ sessionId: sessionIdSchema })
export const sessionInputSchema = z.strictObject({
  sessionId: sessionIdSchema,
  attachmentId: attachmentIdSchema,
  bytes: sessionBytes,
})
export const sessionResizeSchema = z.strictObject({
  sessionId: sessionIdSchema,
  attachmentId: attachmentIdSchema,
  cols: sessionCols,
  rows: sessionRows,
})
/**
 * 1.8.0: why the page names no account. `signed_out` (the person signed out; also
 * what a null without a reason means) ends every session; `unauthorized` (a refused session sent the
 * page to sign in) only clears the account the browser tabs follow, and the sessions run on.
 */
export const sessionSignedOutReasonSchema = z.enum(['signed_out', 'unauthorized'])
export type SessionSignedOutReason = z.infer<typeof sessionSignedOutReasonSchema>
/**
 * The page's signed-in account (null: signed out). A change ends every session of another one.
 * The reason is any short string at the boundary, so a later page's new reason is not refused whole
 * (which would clear nothing): main reads only an exact `unauthorized`; any other is a sign-out.
 */
export const sessionAccountArgsSchema = z.strictObject({
  account: sessionAccountSchema.nullable(),
  reason: z.string().min(1).max(32).exactOptional(),
})
export const sessionNudgesSchema = z.strictObject({ sessionId: sessionIdSchema, on: z.boolean() })
export const sessionAttachedSchema = z.strictObject({ attachmentId: attachmentIdSchema })

/** The tab protocol's text frames, host to tab. */
export const sessionTextFrameSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('host'), ...sessionHostSchema.shape }),
  z.strictObject({
    type: z.literal('mode'),
    input: z.boolean(),
    reason: z.string().max(200).exactOptional(),
  }),
  z.strictObject({
    type: z.literal('size'),
    cols: sessionCols,
    rows: sessionRows,
    owner: z.boolean(),
  }),
  z.strictObject({ type: z.literal('exit'), code: z.number().int().nullable() }),
])
/** One frame of the byte stream: terminal bytes, or a text frame, for one attachment. */
export const sessionDataSchema = z.strictObject({
  sessionId: sessionIdSchema,
  attachmentId: attachmentIdSchema,
  frame: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('bytes'), bytes: z.instanceof(Uint8Array) }),
    z.strictObject({ kind: z.literal('text'), frame: sessionTextFrameSchema }),
  ]),
})
export type SessionData = z.infer<typeof sessionDataSchema>

/**
 * 'session@1', the owner's sessions on this computer. `start`
 * starts one (refusals answer `{ ok: false, why }`); `attach` makes this page the session's input
 * tab (a page attaches a session once: a second attach replaces its first) and its frames arrive
 * on `onData`, the byte stream: `host`, `mode`, `size`, the screen, then live bytes. `input` and
 * `resize` act through that attachment; `share`, `pause` and `nudges` answer the session's state;
 * `stop` ends it. Leaving or reloading the page drops its attachments; the sessions run on.
 * 1.7.0 (additive): `listAdapters`, and `nudge` and `replay`, so the owner's tab reaches
 * every SessionHost@1 method over IPC as over the relay.
 */
export interface SessionApi {
  start(o: SessionStart): Promise<SessionStarted>
  attach(sessionId: string): Promise<{ attachmentId: string }>
  input(sessionId: string, attachmentId: string, bytes: Uint8Array): Promise<void>
  resize(sessionId: string, attachmentId: string, size: SessionSize): Promise<void>
  share(sessionId: string): Promise<SessionState>
  pause(sessionId: string): Promise<SessionState>
  stop(sessionId: string): Promise<void>
  nudges(sessionId: string, on: boolean): Promise<SessionState>
  /** Says which Grover account the page is signed in as; sessions belong to the one that started them. */
  /** 1.8.0: `reason` with a null account, a `SessionSignedOutReason` (any other string: a sign-out). */
  account(account: string | null, reason?: string): Promise<void>
  onData(fn: (data: SessionData) => void): Unsubscribe
  /** 1.7.0, the registered adapters as this computer sees them; local and read-only. */
  listAdapters(): Promise<SessionAdapter[]>
  /** 1.7.0: counts in (never text); the host types the nudge once the agent is idle. */
  nudge(sessionId: string, change: { messages: number; clicks: number }): Promise<void>
  /** 1.7.0: the session's serialized screen and scrollback (at most 4 MB). */
  replay(sessionId: string): Promise<SessionReplay>
}
