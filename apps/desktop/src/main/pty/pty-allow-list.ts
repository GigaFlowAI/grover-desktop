import { execFile } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import type { PtyProbe } from '../../contracts/pty'

// Which binaries a PTY may run, and where they are. Only names on the allow-list run (`claude`; a
// test shell too in dev and test builds); anything else is refused `not-allowed` and nothing
// starts. A binary setup finds (Claude Code) runs only from the path setup remembered:
// neither `probe` nor `resolve` looks for it, and with nothing remembered `probe` answers
// `needsSetup`. Any other allowed name (the test shell) is found on the person's login PATH (what
// their own terminal would see, read once from their login shell and kept for a short while).
// The agent's PATH is the login PATH with the remembered binary's folder first, or, when the login
// shell gave none, the app's own with that folder first. `probe` runs only `<path> --version`,
// bounded in time and output.

/** The binaries every build allows. */
export const PTY_BINARIES = ['claude'] as const
/** The test shell, allowed only in dev and test builds. */
export const PTY_TEST_SHELL = 'sh'

/** How long one version print, or reading the login PATH, may take. */
export const PTY_PROBE_TIMEOUT_MS = 5_000
/** The most stdout read from one of them. */
export const PTY_PROBE_MAX_BYTES = 64 * 1024
/** How long a login PATH read is kept. */
export const LOGIN_PATH_TTL_MS = 60_000

/** The names a build allows. */
export function allowedBinaries(o: { readonly testShell: boolean }): readonly string[] {
  return o.testShell ? [...PTY_BINARIES, PTY_TEST_SHELL] : [...PTY_BINARIES]
}

export type BaseEnv = Readonly<Record<string, string | undefined>>

/** What a run answered: its exit code (null: it never ran or timed out) and stdout. */
export interface RunResult {
  readonly code: number | null
  readonly stdout: string
}
/** Runs a file with its arguments and env; never throws. */
export type Run = (
  file: string,
  args: readonly string[],
  env: Record<string, string>,
) => Promise<RunResult>

/** The real run: `execFile`, bounded in time and output, no shell. */
export const execRun: Run = (file, args, env) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      {
        env,
        timeout: PTY_PROBE_TIMEOUT_MS,
        maxBuffer: PTY_PROBE_MAX_BYTES,
        windowsHide: true,
      },
      (error, stdout) => {
        if (!error) return resolve({ code: 0, stdout: String(stdout) })
        const code = typeof error.code === 'number' ? error.code : null
        resolve({ code, stdout: String(stdout ?? '') })
      },
    )
  })

/** The environment a login shell or a version print sees: only what it needs. */
export function probeEnv(base: BaseEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of ['HOME', 'PATH', 'USER', 'SHELL', 'LANG']) {
    const v = base[name]
    if (v) out[name] = v
  }
  return out
}

/** The person's login shell when it is an absolute path, else /bin/sh. */
export const loginShell = (shell: string | undefined): string =>
  shell && isAbsolute(shell) ? shell : '/bin/sh'

/** The login PATH sits between these in the shell's output (a profile may print its own lines). */
export const PATH_START = '__grover_path_start__'
export const PATH_END = '__grover_path_end__'
/**
 * An interactive login shell, so zsh reads ~/.zshrc too (where nvm, ~/.local/bin and the like
 * usually join PATH); bounded by the run's timeout.
 */
export const LOGIN_SHELL_ARGS: readonly string[] = [
  '-i',
  '-l',
  '-c',
  `printf '%s%s%s\\n' '${PATH_START}' "$PATH" '${PATH_END}'`,
]

/** The PATH between the markers in a shell's output, or null. */
export function pathBetweenMarkers(stdout: string): string | null {
  const start = stdout.lastIndexOf(PATH_START)
  if (start < 0) return null
  const from = start + PATH_START.length
  const end = stdout.indexOf(PATH_END, from)
  if (end < 0) return null
  const path = stdout.slice(from, end).trim()
  return path.length > 0 ? path : null
}

/** The person's login PATH, read from their login shell, kept for LOGIN_PATH_TTL_MS. */
export interface LoginPath {
  /** The PATH, or null when the shell gave none (then the app's own is used). */
  path(): Promise<string | null>
}

export function loginPath(
  o: { base?: BaseEnv; run?: Run; now?: () => number; ttlMs?: number } = {},
): LoginPath {
  const base = o.base ?? process.env
  const run = o.run ?? execRun
  const now = o.now ?? Date.now
  const ttl = o.ttlMs ?? LOGIN_PATH_TTL_MS
  let kept: { at: number; path: Promise<string | null> } | null = null
  const read = async (): Promise<string | null> => {
    const r = await run(loginShell(base['SHELL']), [...LOGIN_SHELL_ARGS], probeEnv(base))
    // An interactive shell may end non-zero after printing (a profile's last command): the
    // markers decide.
    return pathBetweenMarkers(r.stdout)
  }
  return {
    path() {
      if (!kept || now() - kept.at > ttl) kept = { at: now(), path: read().catch(() => null) }
      return kept.path
    },
  }
}

/** Whether `file` is a regular file this user may run. */
export function executable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** A PATH with `dir` first (once), so a script's `#!/usr/bin/env node` finds the node beside it. */
export function pathWith(dir: string, path: string | null | undefined): string {
  const rest = (path ?? '').split(delimiter).filter((d) => d !== '' && d !== dir)
  return [dir, ...rest].join(delimiter)
}

/** The first `name` on `path` that runs; null when none does. */
export function findOnPath(
  name: string,
  path: string,
  runs: (file: string) => boolean = executable,
): string | null {
  for (const dir of path.split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue
    const file = join(dir, name)
    if (runs(file)) return file
  }
  return null
}

/** A version print's first version-looking word, at most 40 characters. */
export function versionOf(stdout: string): string | undefined {
  const m = /\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?/.exec(stdout)
  return m ? m[0].slice(0, 40) : undefined
}

export interface PtyAllowList {
  /** Whether a name is on the allow-list at all. */
  allows(name: string): boolean
  /** The absolute path the name runs from, or null (not allowed, or not installed). */
  resolve(name: string): Promise<string | null>
  /** The login PATH the agent gets, or null when unknown. */
  path(): Promise<string | null>
  /** `<path> --version`, for an allowed name only; anything else is `{ found: false }`. */
  probe(name: string): Promise<PtyProbe>
}

export function createAllowList(o: {
  readonly names: readonly string[]
  readonly login: LoginPath
  readonly base?: BaseEnv
  readonly run?: Run
  readonly runs?: (file: string) => boolean
  /**
   * the binaries setup finds, each with the path it remembered (null: not set up). These
   * are never looked for here.
   */
  readonly setUp?: Readonly<Record<string, () => string | null>>
}): PtyAllowList {
  const base = o.base ?? process.env
  const run = o.run ?? execRun
  const runs = o.runs ?? executable
  const allows = (name: string): boolean => o.names.includes(name)
  const remembered = (name: string): string | null | undefined => o.setUp?.[name]?.()
  // One version print per binary at a time: concurrent probes share it.
  const probing = new Map<string, Promise<PtyProbe>>()
  const resolve = async (name: string): Promise<string | null> => {
    if (!allows(name)) return null
    const kept = remembered(name)
    if (kept !== undefined) return kept !== null && runs(kept) ? kept : null
    const path = (await o.login.path()) ?? base['PATH'] ?? ''
    return findOnPath(name, path, runs)
  }
  /** The agent's PATH: the login PATH (else the app's own) behind the remembered binaries' folders. */
  const agentPath = async (): Promise<string | null> => {
    const login = await o.login.path()
    const dirs = Object.keys(o.setUp ?? {})
      .map((name) => remembered(name))
      .filter((p): p is string => typeof p === 'string')
      .map((p) => dirname(p))
    if (dirs.length === 0) return login
    return dirs.reduceRight<string>((path, dir) => pathWith(dir, path), login ?? base['PATH'] ?? '')
  }
  async function probeOnce(name: string): Promise<PtyProbe> {
    // A set-up binary that isn't set up, or whose remembered file no longer answers, sends the
    // person to setup (Re-check there finds it again); never looked for here.
    const isSetUp = allows(name) && remembered(name) !== undefined
    const missing: PtyProbe = isSetUp ? { found: false, needsSetup: true } : { found: false }
    if (isSetUp && remembered(name) === null) return missing
    const file = await resolve(name).catch(() => null)
    if (!file) return missing
    const env = probeEnv(base)
    const path = await agentPath()
    if (path) env['PATH'] = path
    const r = await run(file, ['--version'], env).catch(() => ({ code: null, stdout: '' }))
    if (r.code !== 0) return missing
    const version = versionOf(r.stdout)
    return version ? { found: true, version } : { found: true }
  }

  return {
    allows,
    resolve,
    path: agentPath,
    probe(name) {
      const now = probing.get(name)
      if (now) return now
      const p = probeOnce(name).finally(() => probing.delete(name))
      probing.set(name, p)
      return p
    },
  }
}
