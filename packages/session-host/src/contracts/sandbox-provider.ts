import type { TermSize } from '@grover/agent-session'
import { z } from 'zod'

// SandboxProvider@1: one interface every place a Grover sandbox can run behind (a cloud VM
// service, a local container, …). SandboxHost is the host core over any registered provider and
// names none: it reads `capabilities`, and each capability's weakest value has a fallback
// (`PROVIDER_FALLBACKS`). Asking a provider for what a capability says it can't do throws
// `Unsupported`.

/** The labels Grover puts on every box, so `list` finds its own again (the orphan sweep). */
export const BOX_LABELS = { session: 'grover.session', chat: 'grover.chat' } as const

/** The two uids of a `users: multi` box: the host program, and the agent it spawns. */
export const BOX_USERS = { host: 'grover-host', agent: 'agent' } as const

export const EGRESS = ['open', 'allow-list', 'none'] as const
export const USERS = ['multi', 'single'] as const
export const PTY = ['native', 'none'] as const
export const PAUSE = ['memory', 'filesystem', 'none'] as const
export const REACH = ['public-url', 'tunnel', 'pty-only'] as const
export const TEMPLATE = ['dockerfile', 'image', 'setup-snapshot', 'none'] as const
export const AUTH_INJECTION = ['env', 'file'] as const

/** Every capability, resolved. Each enum lists its strongest value first. */
export interface ProviderCapabilities {
  /** Whether the box can dial out (the in-box host dials the relay). */
  readonly egress: (typeof EGRESS)[number]
  /** Whether a command can run as another uid (the agent can't read the host's secret). */
  readonly users: (typeof USERS)[number]
  /** A provider PTY. */
  readonly pty: (typeof PTY)[number]
  /** What a pause keeps. */
  readonly pause: (typeof PAUSE)[number]
  /** How the relay reaches in when the box can't dial out. */
  readonly reach: (typeof REACH)[number]
  /** How the box's image is built. */
  readonly template: (typeof TEMPLATE)[number]
  /** The longest a box runs; null: no cap. */
  readonly maxRunMs: number | null
  /** Whether `keepAlive` renews the run window. */
  readonly renew: boolean
  /** How the agent's credential reaches it. */
  readonly authInjection: (typeof AUTH_INJECTION)[number]
  /** Boxes at once; null: no limit the provider sets. */
  readonly maxConcurrent: number | null
}

/** Each capability at its strongest: nothing to fall back from. */
export const STRONGEST_PROVIDER: ProviderCapabilities = {
  egress: 'open',
  users: 'multi',
  pty: 'native',
  pause: 'memory',
  reach: 'public-url',
  template: 'dockerfile',
  maxRunMs: null,
  renew: true,
  authInjection: 'env',
  maxConcurrent: null,
}

/** The capabilities that are numbers: required at @1.0, since no number is a safe weakest. */
export type NumericCapability = 'maxRunMs' | 'maxConcurrent'

/**
 * What each enum capability (and `renew`) reads as when a descriptor leaves it out. The numbers
 * have no entry: @1.0 requires them. A capability a later minor adds gets its weakest here.
 */
export const WEAKEST_PROVIDER: Omit<ProviderCapabilities, NumericCapability> = {
  egress: 'none',
  users: 'single',
  pty: 'none',
  pause: 'none',
  reach: 'pty-only',
  template: 'none',
  renew: false,
  authInjection: 'file',
}

/**
 * Why SandboxHost could not run a session on these capabilities at all (null: it can). The host
 * core runs either in the box, which needs a second uid to keep its secret from the agent and a way
 * to talk to the relay (dial out, or be reached), or beside the relay, which needs the provider's
 * PTY. With neither, the fallbacks conflict: `users: single` wants the host core beside the relay
 * while `pty: none` wants the PTY in the box.
 */
export function providerIneligible(c: ProviderCapabilities): string | null {
  const inBox = c.users === 'multi' && (c.egress !== 'none' || c.reach !== 'pty-only')
  const besideRelay = c.pty === 'native'
  if (inBox || besideRelay) return null
  if (c.users === 'single')
    return 'one uid keeps the host core out of the box, and with no provider PTY it has none to read beside the relay'
  return 'with no provider PTY the host core must run in the box, which can neither dial out nor be reached'
}

/** Whether SandboxHost can run a session on a provider with these capabilities. */
export function providerEligible(c: ProviderCapabilities): boolean {
  return providerIneligible(c) === null
}

type EnumCapability = 'egress' | 'users' | 'pty' | 'pause' | 'reach' | 'template' | 'authInjection'

/**
 * The fallback SandboxHost runs under for each capability value below its strongest:
 * every weaker value has one, so nothing degrades silently. The two numbers and `renew` are below.
 */
export const PROVIDER_FALLBACKS: {
  readonly [K in EnumCapability]: Readonly<Partial<Record<ProviderCapabilities[K], string>>>
} = {
  egress: { 'allow-list': 'allow-the-relay', none: 'reach-in' },
  users: { single: 'host-beside-relay' },
  pty: { none: 'node-pty-in-box' },
  pause: { filesystem: 'restart-in-workspace', none: 'stop-and-reseed' },
  reach: { tunnel: 'reach-by-channel', 'pty-only': 'host-beside-relay' },
  template: {
    image: 'install-on-image',
    'setup-snapshot': 'install-on-snapshot',
    none: 'install-at-create',
  },
  authInjection: { file: 'credential-file' },
}

export interface ProviderFallback {
  readonly capability: keyof ProviderCapabilities
  readonly fallback: string
}

/** The fallbacks a provider's capabilities put SandboxHost under, one per weaker capability. */
export function providerFallbacks(c: ProviderCapabilities): readonly ProviderFallback[] {
  const out: ProviderFallback[] = []
  const table = PROVIDER_FALLBACKS as Readonly<
    Record<EnumCapability, Readonly<Record<string, string>>>
  >
  for (const capability of Object.keys(table) as EnumCapability[]) {
    const fallback = table[capability][c[capability]]
    if (fallback) out.push({ capability, fallback })
  }
  if (c.maxRunMs !== null) out.push({ capability: 'maxRunMs', fallback: 'end-at-cap' })
  if (!c.renew) out.push({ capability: 'renew', fallback: 'no-renewal' })
  if (c.maxConcurrent !== null)
    out.push({ capability: 'maxConcurrent', fallback: 'start-refused-when-busy' })
  return out
}

const envName = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/)

export const sandboxProviderDescriptorSchema = z
  .object({
    id: z.string(),
    /** What a person may see ("Grover sandbox" is the host's label; this is the provider's). */
    title: z.string().min(1).max(40),
    implements: z
      .object({
        contract: z.literal('sandbox-provider'),
        major: z.literal(1),
        minor: z.number().int().min(0),
      })
      .strict(),
    /**
     * Env keys the provider reads in the API (`packages/env/src/keys.js`); never put in a box. The
     * provider is handed these and no others (`declaredSecrets`).
     */
    secrets: z.array(envName),
    capabilities: z
      .object({
        egress: z.enum(EGRESS).optional(),
        users: z.enum(USERS).optional(),
        pty: z.enum(PTY).optional(),
        pause: z.enum(PAUSE).optional(),
        reach: z.enum(REACH).optional(),
        template: z.enum(TEMPLATE).optional(),
        /** Required at @1.0 (null: no cap). */
        maxRunMs: z.number().int().positive().nullable(),
        renew: z.boolean().optional(),
        authInjection: z.enum(AUTH_INJECTION).optional(),
        /** Required at @1.0 (null: no limit the provider sets). */
        maxConcurrent: z.number().int().positive().nullable(),
      })
      .strict(),
  })
  .strict()

export type SandboxProviderDescriptor = z.infer<typeof sandboxProviderDescriptorSchema>

export function providerCapabilities(d: SandboxProviderDescriptor): ProviderCapabilities {
  const c = d.capabilities
  return {
    egress: c.egress ?? WEAKEST_PROVIDER.egress,
    users: c.users ?? WEAKEST_PROVIDER.users,
    pty: c.pty ?? WEAKEST_PROVIDER.pty,
    pause: c.pause ?? WEAKEST_PROVIDER.pause,
    reach: c.reach ?? WEAKEST_PROVIDER.reach,
    template: c.template ?? WEAKEST_PROVIDER.template,
    maxRunMs: c.maxRunMs,
    renew: c.renew ?? WEAKEST_PROVIDER.renew,
    authInjection: c.authInjection ?? WEAKEST_PROVIDER.authInjection,
    maxConcurrent: c.maxConcurrent,
  }
}

export interface BoxRef {
  readonly provider: string
  readonly id: string
}

export interface BoxSpec {
  /**
   * A logical template name (`grover-agent-session`), never a provider's own reference: each
   * provider maps it to its template, image or snapshot itself (or, at `template: none`, installs
   * at create), so callers name no provider's image.
   */
  readonly template: string
  readonly size: { readonly cpus: number; readonly memoryMb: number }
  /**
   * The agent's own credential only, readable by the agent's uid; refused (Unsupported) when
   * `authInjection` is `file`.
   */
  readonly env: Readonly<Record<string, string>>
  /** `BOX_LABELS` and their values. */
  readonly labels: Readonly<Record<string, string>>
  /**
   * Hosts the box needs to dial (the relay's). `egress: allow-list` allows these and nothing else;
   * `open` allows everything; `none` nothing.
   */
  readonly egressAllow?: readonly string[]
  /** How long the box should run before it pauses or ends; the provider clamps it to `maxRunMs`. */
  readonly runMs?: number
}

export interface ListedBox {
  readonly ref: BoxRef
  readonly state: 'running' | 'paused'
  readonly labels: Readonly<Record<string, string>>
}

export interface BoxFile {
  /** Absolute in the box. */
  readonly path: string
  readonly bytes: Uint8Array
  /** Default 0o644; honored, or set by chmod after. */
  readonly mode?: number
}

export interface ExecOptions {
  readonly env?: Readonly<Record<string, string>>
  readonly cwd?: string
  /** Run as this uid (`BOX_USERS`); Unsupported when `users` is `single`. */
  readonly user?: string
  /** Detached: resolves once started, with no code. */
  readonly background?: boolean
}

export interface ExecResult {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

export interface PtyOpen {
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly cwd: string
  readonly user?: string
  readonly size: TermSize
}

/** How a PTY ended: its process exited, or the provider lost it (a pause that kept no memory). */
export type PtyExit =
  { readonly how: 'exit'; readonly code: number | null } | { readonly how: 'lost' }

/** A PTY in a box. The host core's `PtySource` wraps one (the `pty-only` fallback). */
export interface ProviderPty {
  /** Bytes as they come, raw; returns its unsubscribe. */
  onData(listener: (bytes: Uint8Array) => void): () => void
  write(bytes: Uint8Array): void
  resize(size: TermSize): void
  readonly exited: Promise<PtyExit>
  kill(): Promise<void>
  /** Picks the same process's stream up again after a drop; absent when the provider can't. */
  reattach?(): Promise<void>
}

/** How the relay reaches a box that can't dial out. */
export type Reach =
  | {
      readonly kind: 'url'
      readonly url: string
      readonly headers: Readonly<Record<string, string>>
    }
  | { readonly kind: 'channel'; open(): Promise<ReachChannel> }

export interface ReachChannel {
  send(text: string): void
  onMessage(listener: (text: string) => void): void
  close(): void
}

/** A create refused because the provider is at its own limit of boxes. */
export class ProviderFull extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderFull'
  }
}

/** A ref the provider doesn't hold (never made, or destroyed). */
export class NoBox extends Error {
  constructor(ref: BoxRef) {
    super(`no ${ref.provider} box ${ref.id}`)
    this.name = 'NoBox'
  }
}

/** SandboxProvider@1's methods, besides `capabilities` and the optional `keepAlive`. */
export const PROVIDER_METHODS = [
  'create',
  'openPty',
  'exec',
  'writeFiles',
  'reach',
  'pause',
  'resume',
  'destroy',
  'list',
] as const

export interface SandboxProvider {
  readonly capabilities: ProviderCapabilities
  create(spec: BoxSpec): Promise<BoxRef>
  /** Unsupported when `pty` is `none`. */
  openPty(ref: BoxRef, o: PtyOpen): Promise<ProviderPty>
  exec(ref: BoxRef, argv: readonly string[], o?: ExecOptions): Promise<ExecResult>
  writeFiles(ref: BoxRef, files: readonly BoxFile[]): Promise<void>
  /** Unsupported when `reach` is `pty-only`. */
  reach(ref: BoxRef, port: number): Promise<Reach>
  /** Unsupported when `pause` is `none`. */
  pause(ref: BoxRef): Promise<void>
  resume(ref: BoxRef): Promise<void>
  /** Leaves nothing in `list`; destroying a gone box is not an error. */
  destroy(ref: BoxRef): Promise<void>
  /** The boxes carrying every one of `labels`. */
  list(labels: Readonly<Record<string, string>>): Promise<readonly ListedBox[]>
  /** Present iff `renew`. */
  keepAlive?(ref: BoxRef, ms: number): Promise<void>
}

/** Reads one of the descriptor's `secrets` (in the API, never in a box). */
export type SecretReader = (name: string) => string | undefined

/** A reader over `env` that answers only the names the descriptor declares (the kit, SandboxHost). */
export function declaredSecrets(
  d: Pick<SandboxProviderDescriptor, 'secrets'>,
  env: Readonly<Record<string, string | undefined>>,
): SecretReader {
  const declared = new Set(d.secrets)
  return (name) => (declared.has(name) ? env[name] : undefined)
}

/** What the provider registry holds. */
export interface SandboxProviderEntry {
  readonly descriptor: SandboxProviderDescriptor
  /** The provider against its real service, with only its declared secrets (`declaredSecrets`). */
  open(secrets: SecretReader): SandboxProvider
  /**
   * The provider over its recorded API (`fixtures/`). The recorded kit run (the merge gate)
   * opens every provider this way and refuses one without it: `open` reaches the real service.
   */
  recorded?(): SandboxProvider
}
