// The environment a PTY's agent gets. Nothing of the desktop's own environment reaches it but the
// allow-list (HOME PATH LANG SHELL USER, with TERM always xterm-256color), the names the plan asks
// to inherit from this computer, and the plan's own values. A plan can't override the allow-list,
// nor set or inherit a loader variable (one that makes a loader, runtime or shell run code of the
// setter's choosing). These lists are the agent-session package's, copied so the desktop needs no
// session package; the package's `pty-env-parity.rules.spec.ts` reads this file and holds them
// equal.

/** The environment every agent gets from this computer. */
export const PTY_ENV_ALLOW_LIST = ['HOME', 'PATH', 'LANG', 'TERM', 'SHELL', 'USER'] as const

/** Names no plan may set or inherit. */
export const PTY_LOADER_ENV: readonly RegExp[] = [
  /^LD_/,
  /^DYLD_/,
  /^NODE_OPTIONS$/,
  /^NODE_PATH$/,
  /^BASH_ENV$/,
  /^ENV$/,
  /^ZDOTDIR$/,
  /^PROMPT_COMMAND$/,
  /^IFS$/,
  /^PYTHON(STARTUP|PATH|HOME)$/,
  /^PERL5(OPT|LIB)$/,
  /^RUBY(OPT|LIB)$/,
  /^(JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS)$/,
]

/** What every agent's terminal says it is. */
export const PTY_TERM = 'xterm-256color'

/** An env name a plan may use at all. */
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/

export type BaseEnv = Readonly<Record<string, string | undefined>>

const allowListed = (name: string): boolean =>
  (PTY_ENV_ALLOW_LIST as readonly string[]).includes(name)
const loader = (name: string): boolean => PTY_LOADER_ENV.some((re) => re.test(name))
const planMay = (name: string): boolean =>
  ENV_NAME.test(name) && !allowListed(name) && !loader(name)

/**
 * The agent's whole environment: the allow-list from `base` (with `path`, the login PATH, in place
 * of the desktop's own when known), TERM, the plan's `inherit` names from `base`, then its `env`.
 */
export function ptyEnv(
  base: BaseEnv,
  plan: { readonly inherit: readonly string[]; readonly env: Readonly<Record<string, string>> },
  path?: string | null,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of PTY_ENV_ALLOW_LIST) {
    const v = base[name]
    if (v) out[name] = v
  }
  if (path) out['PATH'] = path
  out['TERM'] = PTY_TERM
  for (const name of plan.inherit) {
    const v = base[name]
    if (v && planMay(name)) out[name] = v
  }
  for (const [name, v] of Object.entries(plan.env)) if (planMay(name)) out[name] = v
  return out
}
