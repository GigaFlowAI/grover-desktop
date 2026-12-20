import { ptyGrantSchema } from '@grover/device-protocol'
import { z } from 'zod'

type Unsubscribe = () => void

// ── pty@1 (agent sessions revision 4, bridge 1.10.0) ──
// The desktop lends the page a terminal and nothing more: it runs an allow-listed binary in a PTY
// from a launch plan it redeems itself, and moves bytes, sizes, exits and signals. No session,
// role, screen or nudge crosses here; the page's controller owns all of that. Imports only zod and
// the protocol package (the launch grant's shape is the protocol's).

/** A PTY's size bounds (the tab protocol's). */
export const PTY_COLS = { min: 10, max: 500 } as const
export const PTY_ROWS = { min: 5, max: 200 } as const
/** The most bytes one `write` carries (a longer paste is sent in parts). */
export const PTY_WRITE_MAX = 64 * 1024
/** The raw output `attach` answers with: the last this many bytes. */
export const PTY_TAIL_MAX = 1024 * 1024
/** Past this many bytes the page has not acked, the desktop stops reading the PTY. */
export const PTY_UNACKED_MAX = 1024 * 1024

/** A PTY's id on this computer. */
export const ptyIdSchema = z.string().min(1).max(100)
/** The session id the plan names (the API's row), as `spawn` and `list` report it. */
const ptySessionSchema = z.string().min(1).max(100)

const ptyCols = z.number().int().min(PTY_COLS.min).max(PTY_COLS.max)
const ptyRows = z.number().int().min(PTY_ROWS.min).max(PTY_ROWS.max)
export const ptySizeSchema = z.strictObject({ cols: ptyCols, rows: ptyRows })
export type PtySize = z.infer<typeof ptySizeSchema>

/** A binary's name as the page asks for it: a bare name, never a path. */
export const ptyBinarySchema = z.string().regex(/^[a-z][a-z0-9._-]{0,63}$/)
/** A launch grant as the page holds it (the protocol's shape); only the API reads it. */
export const ptyGrantArgSchema = ptyGrantSchema

/**
 * What `probe` answers: whether the binary runs here, and its version when it printed one.
 * `needsSetup` (bridge 2.1.0): not found because setup has remembered no path for it yet
 * (Claude Code before its setup step); the page shows "not set up" and a way to the step.
 */
export const ptyProbeSchema = z.strictObject({
  found: z.boolean(),
  version: z.string().min(1).max(40).exactOptional(),
  needsSetup: z.literal(true).exactOptional(),
})
export type PtyProbe = z.infer<typeof ptyProbeSchema>

/** Why a spawn was refused: the plan's binary, the grant, or the cap on live PTYs. */
export const PTY_SPAWN_REFUSALS = ['not-allowed', 'grant', 'busy'] as const
export const ptySpawnedSchema = z.union([
  z.strictObject({ ok: z.literal(true), ptyId: ptyIdSchema, session: ptySessionSchema }),
  z.strictObject({ ok: z.literal(false), refused: z.enum(PTY_SPAWN_REFUSALS) }),
])
export type PtySpawned = z.infer<typeof ptySpawnedSchema>

/** Raw bytes, over any buffer (a PTY's output may sit on a shared one). */
const ptyBytes = z.custom<Uint8Array>((v) => v instanceof Uint8Array, 'bytes expected')
/** What `attach` answers: the PTY's last raw output, at most PTY_TAIL_MAX bytes. */
export const ptyAttachedSchema = z.strictObject({
  tail: ptyBytes.refine((b) => b.byteLength <= PTY_TAIL_MAX, 'tail too long'),
})
export type PtyAttached = z.infer<typeof ptyAttachedSchema>

/** One live PTY of the bound account, as `list` names it. */
export const ptyListedSchema = z.strictObject({
  ptyId: ptyIdSchema,
  session: ptySessionSchema,
  size: ptySizeSchema,
})
export type PtyListed = z.infer<typeof ptyListedSchema>

/** Events, to the main view only. */
export const ptyDataSchema = z.strictObject({ ptyId: ptyIdSchema, bytes: ptyBytes })
export type PtyData = z.infer<typeof ptyDataSchema>
export const ptyExitSchema = z.strictObject({
  ptyId: ptyIdSchema,
  code: z.number().int().nullable(),
})
export type PtyExit = z.infer<typeof ptyExitSchema>
export const ptySignalSchema = z.strictObject({
  ptyId: ptyIdSchema,
  name: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/),
})
export type PtySignal = z.infer<typeof ptySignalSchema>

/** The channels' arguments. */
export const ptyProbeArgsSchema = z.strictObject({ binary: ptyBinarySchema })
export const ptySpawnArgsSchema = z.strictObject({ grant: ptyGrantArgSchema, size: ptySizeSchema })
export const ptyIdArgsSchema = z.strictObject({ ptyId: ptyIdSchema })
export const ptyWriteArgsSchema = z.strictObject({
  ptyId: ptyIdSchema,
  bytes: ptyBytes.refine((b) => b.byteLength <= PTY_WRITE_MAX, 'too many bytes'),
})
/** chat lines for one PTY's `chat.md`, in its config folder. */
export const PTY_CHAT_MAX = 64 * 1024
export const ptyChatArgsSchema = z.strictObject({
  ptyId: ptyIdSchema,
  text: z.string().min(1).max(PTY_CHAT_MAX),
})
export const ptyResizeArgsSchema = z.strictObject({ ptyId: ptyIdSchema, size: ptySizeSchema })
/** An ack counts bytes the page took since its last one; more than it was sent is read as all. */
export const ptyAckArgsSchema = z.strictObject({
  ptyId: ptyIdSchema,
  bytes: z
    .number()
    .int()
    .min(0)
    .max(2 ** 31 - 1),
})

/**
 * `app.account` on `app@1`: the page's signed-in account (null: signed out), with an optional
 * reason: the one binding the app keeps. Main reads only an exact `unauthorized` (a refused call sent the page to sign in: nothing is ended);
 * any other reason, or none, with a null account is a sign-out.
 */
export const appAccountArgsSchema = z.strictObject({
  account: z.string().min(1).max(100).nullable(),
  reason: z.string().min(1).max(32).exactOptional(),
})
export type AppAccountArgs = z.infer<typeof appAccountArgsSchema>

/**
 * 'pty@1' (bridge 1.10.0): this computer's PTYs for the signed-in account. `probe` runs only an
 * allow-listed binary's `--version`. `spawn` takes a launch grant, never argv: the desktop redeems
 * it with the API over its own device socket and runs the plan's binary in a fresh session folder;
 * a refusal resolves `{ ok: false, refused }`. `attach` answers the last raw output, then
 * `onData` carries the live bytes; one controller at a time, so a new attach replaces the old.
 * `ack` returns bytes the page has taken: past PTY_UNACKED_MAX unacked the PTY stops being read
 * (the agent blocks) until the next ack. `list` names the bound account's live PTYs, for a
 * reloaded page to attach again. A PTY outlives its page and ends on `kill`, its own exit, a change
 * of account or a sign-out, or the app quitting. Another account's or an unknown PTY is
 * `not_found`.
 */
export interface PtyApi {
  probe(binary: string): Promise<{ found: boolean; version?: string; needsSetup?: true }>
  spawn(grant: string, size: PtySize): Promise<PtySpawned>
  attach(ptyId: string): Promise<{ tail: Uint8Array }>
  write(ptyId: string, bytes: Uint8Array): Promise<void>
  resize(ptyId: string, size: PtySize): Promise<void>
  /** appends chat lines to the session's `chat.md` (config folder); `not_found` if not yours. */
  chat(ptyId: string, text: string): Promise<void>
  kill(ptyId: string): Promise<void>
  list(): Promise<PtyListed[]>
  ack(ptyId: string, bytes: number): Promise<void>
  onData(fn: (d: PtyData) => void): Unsubscribe
  onExit(fn: (e: PtyExit) => void): Unsubscribe
  onSignal(fn: (s: PtySignal) => void): Unsubscribe
}

/** 'app@1' (1.10.0): which Grover account the page is signed in as; the binding every area reads. */
export interface AppApi {
  account(account: string | null, reason?: string): Promise<void>
}
