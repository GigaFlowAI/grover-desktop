import { z } from 'zod'

// Claude Code on this computer, a step of setup
// (`setup@1`, bridge 2.1.0). Finding it is a machine power: the desktop asks the login shell, looks
// in the usual install folders, checks the file answers `--version` as Claude Code, and remembers
// the path on this computer. The person can choose the file or type its path instead. Start's probe
// and the PTY's spawn only read what setup remembered. The path stays on this computer: the
// page shows it, and nothing sends it to Grover's servers. Imports only zod.

/** The longest path the desktop takes or answers. */
export const CLAUDE_PATH_MAX = 1024

const claudePath = z.string().min(1).max(CLAUDE_PATH_MAX)
const claudeVersion = z.string().min(1).max(40)

/** What setup remembers: nothing yet, or the file and the version it printed when it was checked. */
export const claudeCodeStatusSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('not_set_up') }),
  z.strictObject({ state: z.literal('set'), path: claudePath, version: claudeVersion }),
])
export type ClaudeCodeStatus = z.infer<typeof claudeCodeStatusSchema>

/**
 * Why a check, a typed path or a chosen file set nothing: `not_found` (no file there, or it doesn't
 * run), `not_claude` (it ran, but didn't answer as Claude Code), `cancelled` (the file picker was
 * closed).
 */
export const CLAUDE_CODE_FAILURES = ['not_found', 'not_claude', 'cancelled'] as const
export const claudeCodeResultSchema = z.union([
  z.strictObject({ ok: z.literal(true), status: claudeCodeStatusSchema }),
  z.strictObject({ ok: z.literal(false), why: z.enum(CLAUDE_CODE_FAILURES) }),
])
export type ClaudeCodeResult = z.infer<typeof claudeCodeResultSchema>

/** `setup.claudeUse`'s argument: a path as the person typed it (`~/` is this computer's home). */
export const claudeUseArgsSchema = z.strictObject({ path: claudePath })

/**
 * `setup.claude` (bridge 2.1.0): Claude Code on this computer. `status` reads what is remembered
 * and runs nothing. `check` re-checks the remembered file and, when there is none or it no longer
 * answers, looks for Claude Code (the login shell, then the usual folders) and remembers what it
 * found; with nothing found it forgets the old path. `use` takes a typed path and `choose` a file
 * from the system's file picker, each checked the same way and remembered only when it answers.
 */
export interface ClaudeSetupApi {
  status(): Promise<ClaudeCodeStatus>
  check(): Promise<ClaudeCodeResult>
  use(path: string): Promise<ClaudeCodeResult>
  choose(): Promise<ClaudeCodeResult>
}
