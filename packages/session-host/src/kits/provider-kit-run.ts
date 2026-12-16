import { KitRunRefused, type KitRun } from '@grover/agent-session/testing'
import {
  declaredSecrets,
  type ProviderPty,
  type SandboxProvider,
  type SandboxProviderEntry,
  type SecretReader,
} from '../contracts/sandbox-provider'

// How the SandboxProvider@1 kit opens and drives a provider: its options (recorded or live), the
// dial-out targets, a wait with a limit, and a PTY's output as text.

export interface ProviderKitOptions {
  /** Opens the provider for one test: recorded or live. */
  readonly open: () => SandboxProvider
  /** Live runs only: the secrets the run holds, none of whose values may reach the box. */
  readonly secrets?: SecretReader
  /** A live API takes longer than a recording. */
  readonly timeoutMs?: number
  /** Names the run when one provider runs more than once (the fake at other capabilities). */
  readonly label?: string
  /** URLs the box dials: `allowed` is on the spec's `egressAllow`, `other` is not. */
  readonly dial?: { readonly allowed: string; readonly other: string }
}

/**
 * How the kit spec opens a provider. Recorded: over its recording, and a provider with none is
 * refused (its `open` would reach the real service). Live: `open` with only the secrets the
 * descriptor declares, read from `env` (as SandboxHost does).
 */
export function providerKitOptions(
  run: KitRun,
  entry: SandboxProviderEntry,
  env: Readonly<Record<string, string | undefined>>,
): ProviderKitOptions {
  const d = entry.descriptor
  if (run.mode === 'recorded') {
    const recorded = entry.recorded?.bind(entry)
    if (!recorded)
      throw new KitRunRefused(
        `${d.id} has no recording: add recorded() over its fixtures/, or run it live in a sandbox`,
      )
    return { open: recorded }
  }
  const secrets = declaredSecrets(d, env)
  return { open: () => entry.open(secrets), secrets, timeoutMs: 120_000 }
}

/** The dial-out targets when a run names none (the fake and recordings answer them). */
export const KIT_DIAL = {
  allowed: 'https://relay.example.test/health',
  other: 'https://elsewhere.example.test/',
} as const

const dec = new TextDecoder()

export const until = async (what: () => boolean | Promise<boolean>, ms = 8000): Promise<void> => {
  for (const end = Date.now() + ms; !(await what()); await new Promise((r) => setTimeout(r, 20)))
    if (Date.now() > end) throw new Error('timed out')
}

/** A PTY's output so far, as text. */
export const reader = (pty: ProviderPty): (() => string) => {
  let seen = ''
  pty.onData((b) => {
    seen += dec.decode(b)
  })
  return () => seen
}
