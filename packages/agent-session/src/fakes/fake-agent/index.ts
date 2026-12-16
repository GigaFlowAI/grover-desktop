import type { AgentAdapter, LaunchContext, LaunchPlan } from '../../contracts/agent-adapter'

// The fake agent (tests only; registered by the specs that need it, never in `adapters/index.ts`).
// A shell loop that echoes each line it reads, runs its idle hook (which touches the idle file) and
// prints a prompt. It declares every capability at its strongest, so the adapter kit checks each
// placement for real. It emits no prompt text: P1 and P2 are whatever the context carries.

/** `$1` is the idle hook; the rest of argv is the agent's flags, which the loop ignores. */
const LOOP = 'while IFS= read -r line; do printf "%s\\n" "$line"; sh "$1"; printf "> "; done'

const TOOLS = {
  grover_canvas_read: 'mcp__grover__grover_canvas_read',
  grover_canvas_write: 'mcp__grover__grover_canvas_write',
  grover_read_threads: 'mcp__grover__grover_read_threads',
} as const

function launch(ctx: LaunchContext): LaunchPlan {
  const hook = `${ctx.configDir}/idle-hook.sh`
  const mcp = {
    mcpServers: {
      grover: {
        type: 'http',
        url: ctx.mcpUrl,
        headers: { Authorization: `Bearer \${${ctx.tokenEnv}}` },
      },
    },
  }
  return {
    argv: [
      'sh',
      '-c',
      LOOP,
      'fake-agent',
      hook,
      '--instructions',
      ctx.instructions,
      '--mcp-config',
      `${ctx.configDir}/mcp.json`,
      '--allowed-tools',
      Object.values(TOOLS).join(','),
      ctx.firstTurn,
    ],
    env: { FAKE_AGENT_HOME: ctx.configDir },
    files: [
      { root: 'config', path: 'mcp.json', text: `${JSON.stringify(mcp, null, 2)}\n` },
      { root: 'config', path: 'idle-hook.sh', text: `: > '${ctx.idleFile}'\n`, mode: 0o700 },
    ],
    typeAfterStart: [],
  }
}

export const FAKE_AGENT: AgentAdapter = {
  descriptor: {
    id: 'fake-agent',
    name: 'Fake agent',
    via: 'Fake agent',
    implements: { contract: 'agent-adapter', major: 1, minor: 0 },
    detect: {
      argv: ['sh', '-c', 'echo 1.0.0'],
      versionRange: '>=1.0.0',
      install: 'Install the fake agent',
    },
    instructions: 'flag',
    firstTurn: 'argv',
    mcp: { transports: ['http'], configFormat: 'claude-json', auth: 'header', tools: TOOLS },
    toolLimit: 'allow-list',
    idle: { signal: 'hook' },
    nudgeInput: 'bracketed-paste',
    credentials: [{ kind: 'own-login' }, { kind: 'api-key-env', env: 'FAKE_AGENT_API_KEY' }],
    env: ['FAKE_AGENT_HOME'],
    headless: null,
  },
  launch,
}
