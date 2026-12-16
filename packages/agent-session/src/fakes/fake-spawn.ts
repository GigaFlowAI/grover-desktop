import { randomBytes } from 'node:crypto'
import { ENV_ALLOW_LIST, SESSION_TOKEN_ENV, type AgentAdapter } from '../contracts/agent-adapter'
import type { StartSpec } from '../contracts/session-host'
import type { Spawned } from '../kits/session-host.kit'

// What FakeHost would spawn the agent with, as a host composes it: the adapter's plan, run with the
// allow-list, a fresh session token in its env var and the plan's own env (tests only).

/** What the fake's agent inherits from the allow-list (made-up values). */
const ALLOWED_ENV: Readonly<Record<(typeof ENV_ALLOW_LIST)[number], string>> = {
  HOME: '/fake-host/home',
  PATH: '/usr/bin:/bin',
  LANG: 'C.UTF-8',
  TERM: 'xterm-256color',
  SHELL: '/bin/sh',
  USER: 'agent',
}

export function fakeSpawn(adapter: AgentAdapter, spec: StartSpec, base: string): Spawned {
  const plan = adapter.launch({
    workspaceDir: `${base}/workspace`,
    configDir: `${base}/config`,
    idleFile: `${base}/config/idle`,
    chat: spec.chat,
    mcpUrl: spec.mcpUrl,
    tokenEnv: SESSION_TOKEN_ENV,
    instructions: spec.prompts.instructions,
    firstTurn: spec.prompts.firstTurn,
  })
  return {
    argv: plan.argv,
    env: {
      ...ALLOWED_ENV,
      ...plan.env,
      [SESSION_TOKEN_ENV]: randomBytes(24).toString('base64url'),
    },
    files: plan.files.map((f) => ({ path: `${f.root}/${f.path}`, text: f.text })),
  }
}
