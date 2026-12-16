import { z } from 'zod'

// AgentAdapter@1: a coding agent (Claude Code, Codex, Gemini CLI, …) is a descriptor (data) plus
// one pure function, `launch(ctx) → LaunchPlan`. The adapter runs nothing: the host runs the plan.
// Core code reads the descriptor's capabilities, never the adapter's id; every capability may be
// left out and then reads as its weakest value, which has a fallback (`ADAPTER_FALLBACKS`).

/** The three Grover tools a session's agent may call, by their server-side names. */
export const SESSION_TOOLS = [
  'grover_canvas_read',
  'grover_canvas_write',
  'grover_read_threads',
] as const
export type SessionTool = (typeof SESSION_TOOLS)[number]

/** The one MCP server a launch plan configures. */
export const MCP_SERVER = 'grover'

/** The environment every agent gets, on either host; the rest is what its descriptor declares. */
export const ENV_ALLOW_LIST = ['HOME', 'PATH', 'LANG', 'TERM', 'SHELL', 'USER'] as const

/** The env var both hosts put the session token in (a context's `tokenEnv`). */
export const SESSION_TOKEN_ENV = 'GROVER_SESSION_TOKEN'

/**
 * Env names that make a loader, runtime or shell run code of the setter's choosing: a descriptor
 * may never set one (a plan's env is data, not a way to inject a library or a startup script).
 */
export const LOADER_ENV = [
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
] as const

/** Idle by quiet output: after a prompt line with a hook or notify signal, and as the fallback. */
export const IDLE_QUIET_MS = 5_000
export const IDLE_QUIET_FALLBACK_MS = 8_000

const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/
const envName = z.string().regex(ENV_NAME)
const label = z.string().min(1).max(40)

/** How P1 (the session's instructions) reaches the agent, strongest first. */
export const INSTRUCTIONS = ['flag', 'file', 'first-turn'] as const
/** How P2 (the first turn) reaches the agent, strongest first. */
export const FIRST_TURN = ['argv', 'typed'] as const
/** Whether the agent's own tools can be limited, strongest first. */
export const TOOL_LIMIT = ['allow-list', 'partial', 'none'] as const
/** How the host learns the agent waits for input, strongest first. */
export const IDLE_SIGNAL = ['hook', 'notify', 'output-quiet'] as const
/** How a nudge is typed, strongest first. */
export const NUDGE_INPUT = ['bracketed-paste', 'plain'] as const
/** MCP transports; a session needs `http` or `sse`. */
export const MCP_TRANSPORTS = ['http', 'sse', 'stdio'] as const
/** How the MCP config carries the token: by reference to its env var, never its value. */
export const MCP_AUTH = ['header', 'env-bearer', 'none'] as const
/**
 * An MCP config file format, by id (`claude-json`, `codex-toml`, …). The adapter kit reads a plan's
 * config with that format's reader (`src/kits/mcp-formats/<id>.ts`) and fails when there is none,
 * so a new format adds a reader and touches no contract.
 */
export const MCP_CONFIG_FORMAT = /^[a-z][a-z0-9-]{0,30}$/
export const CREDENTIAL_KINDS = ['own-login', 'api-key-env', 'subscription-token-env'] as const

export const agentAdapterDescriptorSchema = z
  .object({
    id: z.string(),
    /** What the strip and the Start menu say: "Claude". */
    name: label,
    /** The `via` of a canvas version it writes. */
    via: label,
    implements: z
      .object({
        contract: z.literal('agent-adapter'),
        major: z.literal(1),
        minor: z.number().int().min(0),
      })
      .strict(),
    detect: z
      .object({
        /** Prints the version (run from a login shell by the host). */
        argv: z.array(z.string().min(1)).min(1),
        /** `>=MAJOR.MINOR.PATCH`, the one form in @1. */
        versionRange: z.string().regex(/^>=\d+\.\d+\.\d+$/),
        /** The Start menu's line when it is missing or too old (people-facing, never sent to a model). */
        install: z.string().min(1).max(80),
      })
      .strict(),
    instructions: z.enum(INSTRUCTIONS).optional(),
    firstTurn: z.enum(FIRST_TURN).optional(),
    /** Absent: the agent has no MCP client a session can use (not eligible). */
    mcp: z
      .object({
        transports: z.array(z.enum(MCP_TRANSPORTS)).min(1),
        configFormat: z.string().regex(MCP_CONFIG_FORMAT),
        auth: z.enum(MCP_AUTH),
        /** How the agent names each of the three tools (its allow-list words). */
        tools: z.object({
          grover_canvas_read: z.string().min(1),
          grover_canvas_write: z.string().min(1),
          grover_read_threads: z.string().min(1),
        }),
      })
      .strict()
      .optional(),
    toolLimit: z.enum(TOOL_LIMIT).optional(),
    idle: z
      .object({ signal: z.enum(IDLE_SIGNAL), quietMs: z.number().int().positive().optional() })
      .strict()
      .optional(),
    nudgeInput: z.enum(NUDGE_INPUT).optional(),
    credentials: z
      .array(
        z
          .object({ kind: z.enum(CREDENTIAL_KINDS), env: envName.optional() })
          .strict()
          .refine((c) => (c.kind === 'own-login') === (c.env === undefined), {
            message: 'an env credential names its variable; own-login names none',
          }),
      )
      .min(1),
    /**
     * Env names its plan sets itself (e.g. a config-home variable); values come from the plan. Never
     * a name the host sets (the allow-list, the token, a credential) or a loader variable.
     */
    env: z.array(envName).optional(),
    /** A non-interactive mode, recorded for later hosts; no host of @1 uses it. */
    headless: z
      .object({ argv: z.array(z.string().min(1)).min(1) })
      .strict()
      .nullable()
      .optional(),
  })
  .strict()
  .superRefine((d, ctx) => {
    const hostSets = new Set<string>([
      ...ENV_ALLOW_LIST,
      SESSION_TOKEN_ENV,
      ...d.credentials.flatMap((c) => (c.env ? [c.env] : [])),
    ])
    for (const name of d.env ?? []) {
      if (hostSets.has(name))
        ctx.addIssue({ code: 'custom', path: ['env'], message: `${name} is set by the host` })
      else if (LOADER_ENV.some((re) => re.test(name)))
        ctx.addIssue({ code: 'custom', path: ['env'], message: `${name} is a loader variable` })
    }
  })

export type AgentAdapterDescriptor = z.infer<typeof agentAdapterDescriptorSchema>

/** What the host hands `launch`. The session token is not in it: the plan names its env var. */
export interface LaunchContext {
  /** Absolute; the agent's cwd. */
  readonly workspaceDir: string
  /** Absolute and outside the workspace: the agent's config files go here. */
  readonly configDir: string
  /** A file in `configDir` an idle hook or notify program touches. */
  readonly idleFile: string
  readonly chat: { readonly id: string; readonly name: string }
  readonly mcpUrl: string
  /** The env var that holds the session token at run time. */
  readonly tokenEnv: string
  /** P1, filled. */
  readonly instructions: string
  /** P2, filled. */
  readonly firstTurn: string
}

export interface LaunchFile {
  readonly root: 'workspace' | 'config'
  /** Relative to its root (`isInsideRoot`). */
  readonly path: string
  readonly text: string
  /** Default 0o600. */
  readonly mode?: number
}

/** The plan the host runs, in the workspace. */
export interface LaunchPlan {
  readonly argv: readonly string[]
  /** Only names the descriptor's `env` declares; the host adds the allow-list, the token and credentials. */
  readonly env: Readonly<Record<string, string>>
  readonly files: readonly LaunchFile[]
  /** Typed once the agent first waits, in order: only for `first-turn` instructions or a `typed` first turn. */
  readonly typeAfterStart: readonly string[]
}

export interface AgentAdapter {
  readonly descriptor: AgentAdapterDescriptor
  /** Pure: no fs, process or network; the same context gives the same plan. */
  launch(ctx: LaunchContext): LaunchPlan
}

/** Every capability with its value, absent ones at their weakest. */
export interface AdapterCapabilities {
  readonly instructions: (typeof INSTRUCTIONS)[number]
  readonly firstTurn: (typeof FIRST_TURN)[number]
  readonly mcp: NonNullable<AgentAdapterDescriptor['mcp']> | null
  readonly toolLimit: (typeof TOOL_LIMIT)[number]
  readonly idle: { readonly signal: (typeof IDLE_SIGNAL)[number]; readonly quietMs: number }
  readonly nudgeInput: (typeof NUDGE_INPUT)[number]
  readonly credentials: AgentAdapterDescriptor['credentials']
  readonly headless: { readonly argv: readonly string[] } | null
}

export function adapterCapabilities(d: AgentAdapterDescriptor): AdapterCapabilities {
  const signal = d.idle?.signal ?? 'output-quiet'
  return {
    instructions: d.instructions ?? 'first-turn',
    firstTurn: d.firstTurn ?? 'typed',
    mcp: d.mcp ?? null,
    toolLimit: d.toolLimit ?? 'none',
    idle: {
      signal,
      quietMs:
        d.idle?.quietMs ?? (signal === 'output-quiet' ? IDLE_QUIET_FALLBACK_MS : IDLE_QUIET_MS),
    },
    nudgeInput: d.nudgeInput ?? 'plain',
    credentials: d.credentials,
    headless: d.headless ?? null,
  }
}

/**
 * A fallback the session runs under, where a person sees it, and its chip (people-facing; null:
 * none shown). `start`: the Start menu (the agent or the sandbox row greyed); `tab`: a chip in the
 * running session's host frame. A host puts only `tab` fallbacks in its notices.
 */
export interface AdapterFallback {
  readonly capability:
    'mcp' | 'toolLimit' | 'instructions' | 'firstTurn' | 'idle' | 'nudgeInput' | 'credentials'
  readonly fallback:
    | 'cannot-start'
    | 'tools-not-limited'
    | 'instructions-first-message'
    | 'first-turn-typed'
    | 'nudges-timed'
    | 'plain-input'
    | 'sandbox-needs-key'
  readonly surface: 'tab' | 'start'
  readonly chip: string | null
}

/** When a capability is missing, nothing degrades silently. */
export const ADAPTER_FALLBACKS: Readonly<Record<AdapterFallback['fallback'], AdapterFallback>> = {
  'cannot-start': {
    capability: 'mcp',
    fallback: 'cannot-start',
    surface: 'start',
    chip: "can't reach Grover",
  },
  'tools-not-limited': {
    capability: 'toolLimit',
    fallback: 'tools-not-limited',
    surface: 'tab',
    chip: 'tools: not limited',
  },
  'instructions-first-message': {
    capability: 'instructions',
    fallback: 'instructions-first-message',
    surface: 'tab',
    chip: 'instructions: first message',
  },
  'first-turn-typed': {
    capability: 'firstTurn',
    fallback: 'first-turn-typed',
    surface: 'tab',
    chip: null,
  },
  'nudges-timed': {
    capability: 'idle',
    fallback: 'nudges-timed',
    surface: 'tab',
    chip: 'nudges: timed',
  },
  'plain-input': { capability: 'nudgeInput', fallback: 'plain-input', surface: 'tab', chip: null },
  'sandbox-needs-key': {
    capability: 'credentials',
    fallback: 'sandbox-needs-key',
    surface: 'start',
    chip: 'needs a key',
  },
}

/** Whether a session can start with this agent: it must reach Grover's MCP over HTTP with the token by reference. */
export function adapterEligible(caps: AdapterCapabilities): boolean {
  const mcp = caps.mcp
  if (!mcp) return false
  const http = mcp.transports.includes('http') || mcp.transports.includes('sse')
  return http && (mcp.auth === 'header' || mcp.auth === 'env-bearer')
}

/** The fallbacks a descriptor runs under, one per capability below its strongest value. */
export function adapterFallbacks(d: AgentAdapterDescriptor): readonly AdapterFallback[] {
  const c = adapterCapabilities(d)
  const out: AdapterFallback[] = []
  if (!adapterEligible(c)) out.push(ADAPTER_FALLBACKS['cannot-start'])
  if (c.toolLimit !== 'allow-list') out.push(ADAPTER_FALLBACKS['tools-not-limited'])
  if (c.instructions === 'first-turn') out.push(ADAPTER_FALLBACKS['instructions-first-message'])
  if (c.firstTurn === 'typed') out.push(ADAPTER_FALLBACKS['first-turn-typed'])
  if (c.idle.signal === 'output-quiet') out.push(ADAPTER_FALLBACKS['nudges-timed'])
  if (c.nudgeInput === 'plain') out.push(ADAPTER_FALLBACKS['plain-input'])
  if (!c.credentials.some((x) => x.kind === 'api-key-env'))
    out.push(ADAPTER_FALLBACKS['sandbox-needs-key'])
  return out
}

/** The env names a plan may set: the descriptor's own. The host adds the allow-list, token and credentials. */
export function planEnvNames(d: AgentAdapterDescriptor): readonly string[] {
  return d.env ?? []
}

/** Every env name the agent's process may see: allow-list, token, credentials, the plan's own. */
export function agentEnvNames(d: AgentAdapterDescriptor, tokenEnv: string): readonly string[] {
  const creds = d.credentials.flatMap((c) => (c.env ? [c.env] : []))
  return [...new Set([...ENV_ALLOW_LIST, tokenEnv, ...creds, ...planEnvNames(d)])]
}

/** What `detect.argv` printed, read: ready with its version, or missing / too old with the install line. */
export type Detected =
  | { readonly state: 'ready'; readonly version: string }
  | { readonly state: 'missing'; readonly fix: string }
  | { readonly state: 'too-old'; readonly version: string; readonly fix: string }

export function detected(
  d: AgentAdapterDescriptor,
  probe: { readonly code: number | null; readonly stdout: string },
): Detected {
  const fix = d.detect.install
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(probe.stdout)
  if (probe.code !== 0 || !found) return { state: 'missing', fix }
  const version = found.slice(1, 4).join('.')
  const min = (/(\d+)\.(\d+)\.(\d+)/.exec(d.detect.versionRange) ?? []).slice(1, 4).map(Number)
  const have = found.slice(1, 4).map(Number)
  for (let i = 0; i < 3; i++) {
    const a = have[i] ?? 0
    const b = min[i] ?? 0
    if (a > b) break
    if (a < b) return { state: 'too-old', version, fix }
  }
  return { state: 'ready', version }
}
