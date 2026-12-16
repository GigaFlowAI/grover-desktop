import {
  ENV_ALLOW_LIST,
  LOADER_ENV,
  SESSION_TOKEN_ENV,
  planEnvNames,
  type AgentAdapterDescriptor,
  type LaunchPlan,
} from '@grover/agent-session'

// the agent's whole environment on LocalHost. Nothing of the
// desktop's own environment reaches the agent but the allow-list (HOME PATH LANG SHELL USER, with
// TERM always xterm-256color), the credential variables the adapter declares when the person set
// them (their own key, e.g. ANTHROPIC_API_KEY), the env names the adapter declares (with the plan's
// values), and the session token. A plan can't override what the host sets, nor set a loader
// variable, even if a descriptor that skipped its schema tried.

/** What every agent's terminal says it is. */
export const AGENT_TERM = 'xterm-256color'

export type BaseEnv = Readonly<Record<string, string | undefined>>

export function agentEnv(
  d: AgentAdapterDescriptor,
  plan: LaunchPlan,
  base: BaseEnv,
  token: string,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of ENV_ALLOW_LIST) {
    const v = base[name]
    if (v) out[name] = v
  }
  out['TERM'] = AGENT_TERM
  const credentials = d.credentials.flatMap((c) => (c.env ? [c.env] : []))
  for (const name of credentials) {
    const v = base[name]
    if (v) out[name] = v
  }
  const hostSets = new Set<string>([...ENV_ALLOW_LIST, SESSION_TOKEN_ENV, ...credentials])
  const declared = new Set(planEnvNames(d))
  for (const [name, v] of Object.entries(plan.env))
    if (declared.has(name) && !hostSets.has(name) && !LOADER_ENV.some((re) => re.test(name)))
      out[name] = v
  out[SESSION_TOKEN_ENV] = token
  return out
}
