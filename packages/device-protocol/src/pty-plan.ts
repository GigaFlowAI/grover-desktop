import { z } from 'zod'

// a local agent session's launch.
// The web gets a one-use launch grant when it starts a session; the desktop redeems it over the
// device socket with a `pty.plan` ask and gets back the plan it spawns: the binary, its args, its
// env, the env names it copies from its own env, the files it writes and the signals it watches.
// The plan carries the session's prompts in its args, the chat's canvas among its files and the
// session's own MCP token in its env, never a credential; it is built with the placeholder folders
// of `PTY_PLAN_DIRS`, which the desktop replaces with the session's real folders.

/** The frame type, both ways (1.4). */
export const PTY_PLAN_FRAME = 'pty.plan'

/** a launch grant: 32 random bytes, base64url, redeemed once within 60 s. */
export const ptyGrantSchema = z.string().regex(/^[A-Za-z0-9_-]{32,128}$/)

/**
 * The placeholder absolute folders a plan is built with. The desktop replaces these prefixes in
 * argv, env values and file text with the session's real workspace and config folders.
 */
export const PTY_PLAN_DIRS = {
  workspace: '/__grover__/workspace',
  config: '/__grover__/config',
} as const

/**
 * A path relative to its root and inside it: no leading `/`, no empty, `.` or `..` segment, no
 * backslash and no NUL (the same rule as agent sessions' `isInsideRoot`).
 */
const insideRootSchema = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(
      (p) =>
        !p.startsWith('/') &&
        !p.includes('\\') &&
        !p.includes('\0') &&
        p.split('/').every((s) => s !== '' && s !== '.' && s !== '..'),
      { message: 'a path inside its root' },
    )

const envNameSchema = z.string().regex(/^[A-Z_][A-Z0-9_]{0,63}$/)
const slugSchema = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/)

/** what the desktop spawns for one local agent session. */
export const ptyPlanSchema = z.strictObject({
  /** The agent_session row's id. */
  session: z.string().min(1).max(100),
  binary: slugSchema,
  /** The args after the binary. */
  argv: z.array(z.string().max(8000)).max(64),
  env: z.record(envNameSchema, z.string().max(8000)).refine((e) => Object.keys(e).length <= 64),
  /** Credential env names the desktop copies from its own env. */
  inherit: z.array(envNameSchema).max(16),
  files: z
    .array(
      z.strictObject({
        root: z.enum(['workspace', 'config']),
        path: insideRootSchema(300),
        text: z.string().max(1_000_000),
        mode: z.number().int().min(0).max(0o777).exactOptional(),
      }),
    )
    .max(64),
  signals: z.array(z.strictObject({ name: slugSchema, file: insideRootSchema(100) })).max(8),
})
export type PtyPlan = z.infer<typeof ptyPlanSchema>

/** Device → server: redeem a launch grant for its plan. */
export const ptyPlanAskFrameSchema = z.strictObject({
  type: z.literal(PTY_PLAN_FRAME),
  rid: z.uuid(),
  grant: ptyGrantSchema,
})
export type PtyPlanAskFrame = z.infer<typeof ptyPlanAskFrameSchema>

/**
 * Server → device: the plan, or `refused: 'grant'` (unknown, used, expired or not this device's).
 * Exactly one of the two.
 */
export const ptyPlanAnswerFrameSchema = z
  .strictObject({
    type: z.literal(PTY_PLAN_FRAME),
    rid: z.uuid(),
    plan: ptyPlanSchema.exactOptional(),
    refused: z.enum(['grant']).exactOptional(),
  })
  .refine((f) => (f.plan === undefined) !== (f.refused === undefined), {
    message: 'exactly one of plan and refused',
  })
export type PtyPlanAnswerFrame = z.infer<typeof ptyPlanAnswerFrameSchema>
