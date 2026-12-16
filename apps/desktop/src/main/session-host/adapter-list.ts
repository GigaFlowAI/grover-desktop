import { execFile } from 'node:child_process'
import {
  adapterFallbacks,
  detected,
  type AgentAdapter,
  type AgentAdapterDescriptor,
  type Registry,
} from '@grover/agent-session'
import type { SessionAdapter } from '../../contracts/bridge'
import type { SessionAdapterLister } from './session-bridge'

// `session.listAdapters`, the registered adapters as
// this Mac sees them. Local and read-only: each adapter's own `detect.argv` (a version print) runs
// from a login shell with a short timeout, and nothing else; no session starts, nothing is
// installed, no network is asked. AgentAdapter@1 has no sign-in probe, so `signIn` is `unknown`.
// The Start chips that grey an agent are the descriptor's `start` fallbacks, with the
// host kinds each one greys: a sandbox-only fallback greys only the sandbox row.

/** What a version print answered: its exit code (null: it never ran or timed out) and stdout. */
export interface ProbeResult {
  readonly code: number | null
  readonly stdout: string
}

/** Runs one `detect.argv`; never throws (a failure is `{ code: null }`). */
export type Probe = (argv: readonly string[]) => Promise<ProbeResult>

/** How long one version print may take. */
export const PROBE_TIMEOUT_MS = 5_000
/** The most stdout read from one version print. */
export const PROBE_MAX_BYTES = 64 * 1024

/** Which host kinds a `start` fallback greys an agent on (the sandbox's key only the sandbox). */
const BLOCK_HOSTS: Readonly<Record<string, readonly ('local' | 'sandbox')[]>> = {
  'cannot-start': ['local', 'sandbox'],
  'sandbox-needs-key': ['sandbox'],
}

/** One adapter's answer, from its descriptor and what its version print said. */
export function adapterInfo(d: AgentAdapterDescriptor, probe: ProbeResult): SessionAdapter {
  const found = detected(d, probe)
  const blocked = adapterFallbacks(d).flatMap((f) =>
    f.surface === 'start' && f.chip
      ? [
          {
            key: f.fallback,
            text: f.chip,
            hosts: [...(BLOCK_HOSTS[f.fallback] ?? ['local', 'sandbox'])],
          },
        ]
      : [],
  )
  return {
    id: d.id,
    label: d.name,
    installed: found.state === 'ready',
    ...(found.state === 'missing' ? {} : { version: found.version }),
    signIn: 'unknown',
    ...(blocked.length > 0 ? { blocked } : {}),
  }
}

/** Every registered adapter, probed side by side. */
export function adapterLister(
  adapters: Registry<AgentAdapter>,
  probe: Probe,
): SessionAdapterLister {
  return {
    list: () =>
      Promise.all(
        adapters.all().map(async (a) => {
          const result = await probe(a.descriptor.detect.argv).catch(() => ({
            code: null,
            stdout: '',
          }))
          return adapterInfo(a.descriptor, result)
        }),
      ),
  }
}

/** One argument, quoted for a POSIX shell. */
export const shellQuote = (arg: string): string => `'${arg.replace(/'/g, `'\\''`)}'`

/** The environment a version print sees: only what a login shell needs to find the agent. */
export function probeEnv(
  base: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of ['HOME', 'PATH', 'USER', 'SHELL', 'LANG']) {
    const v = base[name]
    if (v) out[name] = v
  }
  return out
}

/** The login shell a version print runs from: the person's own when it is an absolute path. */
export const probeShell = (shell: string | undefined): string =>
  shell && shell.startsWith('/') ? shell : '/bin/sh'

/** The real probe: `<shell> -l -c '<argv>'`, bounded in time and output. */
export function loginShellProbe(
  base: Readonly<Record<string, string | undefined>> = process.env,
): Probe {
  return (argv) =>
    new Promise((resolve) => {
      execFile(
        probeShell(base['SHELL']),
        ['-l', '-c', argv.map(shellQuote).join(' ')],
        {
          env: probeEnv(base),
          timeout: PROBE_TIMEOUT_MS,
          maxBuffer: PROBE_MAX_BYTES,
          windowsHide: true,
        },
        (error, stdout) => {
          if (!error) return resolve({ code: 0, stdout: String(stdout) })
          const code = typeof error.code === 'number' ? error.code : null
          resolve({ code, stdout: String(stdout ?? '') })
        },
      )
    })
}
