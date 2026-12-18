import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { z } from 'zod'
import {
  CLAUDE_PATH_MAX,
  type ClaudeCodeResult,
  type ClaudeCodeStatus,
} from '../../contracts/claude-code'
import {
  executable,
  execRun,
  loginShell,
  pathWith,
  probeEnv,
  PTY_PROBE_TIMEOUT_MS,
  versionOf,
  type BaseEnv,
  type Run,
} from './pty-allow-list'

// finding Claude Code is a step of setup, done once and
// remembered on this computer. The machine power only: find a file, check it answers `--version` as
// Claude Code, remember it. Where the step shows and what it says is the web app's. Start's
// probe and the PTY's spawn read only what is remembered here and never look on their own.
//
//   check ─► the remembered file still answers? ── yes ─► keep it (its version refreshed)
//              │ no / none
//              ▼
//            the login shell: `command -v claude` (and npm's global prefix), bounded in time
//              ▼
//            ~/.local/bin · ~/.claude/local · /opt/homebrew/bin · /usr/local/bin · <npm prefix>/bin
//              ▼
//            the first that answers as Claude Code is remembered; none: forget the old path

/** The binary setup finds. */
export const CLAUDE_BINARY = 'claude'

/** What the login shell prints between, so a profile's own output never counts. */
export const LOCATE_START = '__grover_claude_start__'
export const LOCATE_MID = '__grover_claude_mid__'
export const LOCATE_END = '__grover_claude_end__'
/**
 * one interactive login shell (so zsh reads ~/.zshrc, where installers add their folder or
 * an alias) prints where `claude` is and npm's global prefix; bounded by the run's timeout.
 */
export const LOCATE_SHELL_ARGS: readonly string[] = [
  '-i',
  '-l',
  '-c',
  `printf '%s\\n' '${LOCATE_START}'; command -v ${CLAUDE_BINARY} 2>/dev/null; printf '%s\\n' '${LOCATE_MID}'; npm prefix -g 2>/dev/null; printf '%s\\n' '${LOCATE_END}'`,
]

/** `~`, `~/…`, `$HOME` or `$HOME/…` on this computer's home; any other text as it is. */
export function expandHome(path: string, home: string | undefined): string {
  if (!home) return path
  if (path === '~' || path === '$HOME') return home
  if (path.startsWith('~/')) return join(home, path.slice(2))
  return path.startsWith('$HOME/') ? join(home, path.slice('$HOME/'.length)) : path
}

/** The first non-empty line between two markers, trimmed; null when the markers are not both there. */
function lineBetween(stdout: string, start: string, end: string): string | null {
  const from = stdout.lastIndexOf(start)
  if (from < 0) return null
  const to = stdout.indexOf(end, from + start.length)
  if (to < 0) return null
  const lines = stdout
    .slice(from + start.length, to)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
  return lines[0] ?? null
}

/**
 * what the login shell said: where `command -v claude` points (an alias such as
 * `alias claude='~/.claude/local/claude'` included), and npm's global prefix. Only absolute paths
 * count.
 */
export function readLocateOutput(
  stdout: string,
  home: string | undefined,
): { readonly shell: string | null; readonly npmPrefix: string | null } {
  const absolute = (p: string | null): string | null => {
    if (!p) return null
    const expanded = expandHome(p, home)
    return isAbsolute(expanded) ? normalize(expanded) : null
  }
  let found = lineBetween(stdout, LOCATE_START, LOCATE_MID)
  const alias = found ? /^alias\s+claude=(['"]?)(.+)\1$/.exec(found) : null
  if (alias) found = (alias[2] ?? '').trim().split(/\s+/)[0] ?? null
  return {
    shell: absolute(found),
    npmPrefix: absolute(lineBetween(stdout, LOCATE_MID, LOCATE_END)),
  }
}

/** the usual install folders, in order: the native installer's, the old local one, Homebrew's, npm's. */
export function commonClaudeFolders(home: string | undefined, npmPrefix: string | null): string[] {
  const folders = [
    ...(home ? [join(home, '.local', 'bin'), join(home, '.claude', 'local')] : []),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    ...(npmPrefix ? [join(npmPrefix, 'bin')] : []),
  ]
  return [...new Set(folders)]
}

/** What a check of one file found. */
export type Checked =
  | { readonly ok: true; readonly path: string; readonly version: string }
  | { readonly ok: false; readonly why: 'not_found' | 'not_claude' }

/**
 * a file is Claude Code when it is an executable file here and `<file> --version` exits 0
 * printing a version and "Claude Code" (as `2.0.14 (Claude Code)`). Runs nothing else. Its PATH is
 * the one the PTY gives it: its own folder, then the login PATH (`path`, else the app's), so
 * an npm `claude` whose `node` is only on the login PATH answers here as it will there.
 */
export async function checkClaude(
  file: string,
  o: {
    readonly base: BaseEnv
    readonly run: Run
    readonly runs: (file: string) => boolean
    readonly path?: string | null
  },
): Promise<Checked> {
  if (!isAbsolute(file) || file.length > CLAUDE_PATH_MAX) return { ok: false, why: 'not_found' }
  const path = normalize(file)
  if (!o.runs(path)) return { ok: false, why: 'not_found' }
  const env = probeEnv(o.base)
  env['PATH'] = pathWith(dirname(path), o.path ?? o.base['PATH'])
  const r = await o.run(path, ['--version'], env).catch(() => ({ code: null, stdout: '' }))
  if (r.code !== 0) return { ok: false, why: 'not_found' }
  const version = versionOf(r.stdout)
  if (!version || !/claude code/i.test(r.stdout)) return { ok: false, why: 'not_claude' }
  return { ok: true, path, version }
}

/** what is remembered on this computer (the desktop's own settings, never the API). */
export interface ClaudeStore {
  read(): { readonly path: string; readonly version: string } | null
  write(value: { readonly path: string; readonly version: string } | null): void
}

const storedSchema = z.strictObject({
  v: z.literal(1),
  path: z.string().min(1).max(CLAUDE_PATH_MAX).refine(isAbsolute),
  version: z.string().min(1).max(40),
})

/** a small JSON file in the app's own folder; unreadable is "not set up". */
export function fileClaudeStore(file: string): ClaudeStore {
  return {
    read() {
      try {
        const p = storedSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')))
        return p.success ? { path: p.data.path, version: p.data.version } : null
      } catch {
        return null
      }
    },
    write(value) {
      if (!value) return rmSync(file, { force: true })
      mkdirSync(dirname(file), { recursive: true })
      const next = `${file}.next`
      rmSync(next, { force: true }) // a leftover keeps its own mode; a new file gets 600
      writeFileSync(next, JSON.stringify({ v: 1, ...value }), { mode: 0o600 })
      renameSync(next, file)
    },
  }
}

/** Memory only, for specs. */
export function memoryClaudeStore(
  start: { readonly path: string; readonly version: string } | null = null,
): ClaudeStore & { writes: number } {
  let value = start
  const s = {
    writes: 0,
    read: () => value,
    write(v: { readonly path: string; readonly version: string } | null) {
      value = v
      s.writes++
    },
  }
  return s
}

/** Claude Code's setup, as `setup.claude` answers it. */
export interface ClaudeCode {
  /** What is remembered; runs nothing. */
  status(): Promise<ClaudeCodeStatus>
  /** The remembered file again, else finds one, and remembers what answers. */
  check(): Promise<ClaudeCodeResult>
  /** A path the person typed (`~/` is home), checked the same way. */
  use(path: string): Promise<ClaudeCodeResult>
  /** The system's file picker, then as `use`. */
  choose(): Promise<ClaudeCodeResult>
  /** the remembered path, for Start's probe and the PTY's spawn; null: not set up. */
  path(): string | null
}

export interface ClaudeCodeDeps {
  readonly store: ClaudeStore
  /** The system's file picker; null when closed. */
  readonly pick: () => Promise<string | null>
  readonly base?: BaseEnv
  readonly run?: Run
  readonly runs?: (file: string) => boolean
  /** The login PATH the PTY gives Claude Code; null or none: the app's own. */
  readonly loginPath?: () => Promise<string | null>
  /** The most the login shell's answer is waited for. */
  readonly locateMs?: number
  readonly log?: (event: string) => void
}

export function createClaudeCode(d: ClaudeCodeDeps): ClaudeCode {
  const base = d.base ?? process.env
  const run = d.run ?? execRun
  const runs = d.runs ?? executable
  const log = d.log ?? (() => undefined)
  const loginPath = d.loginPath ?? (() => Promise.resolve(null))
  const locateMs = d.locateMs ?? PTY_PROBE_TIMEOUT_MS + 1000
  const check = async (file: string): Promise<Checked> =>
    checkClaude(file, { base, run, runs, path: await loginPath().catch(() => null) })
  let kept = d.store.read()

  const remember = (c: { path: string; version: string } | null): void => {
    kept = c
    try {
      d.store.write(c)
    } catch {
      log('claude_code_not_saved') // kept for this run; asked again next launch
    }
  }
  const statusNow = (): ClaudeCodeStatus =>
    kept ? { state: 'set', path: kept.path, version: kept.version } : { state: 'not_set_up' }
  const set = (c: Checked & { ok: true }): ClaudeCodeResult => {
    remember({ path: c.path, version: c.version })
    return { ok: true, status: statusNow() }
  }

  /** the candidates, in order: the login shell's answer, then the usual folders. */
  async function candidates(): Promise<string[]> {
    // A hard deadline too: a profile's background job that holds the shell's output open must not
    // keep the search (and every Re-check that shares it) waiting.
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<{ code: null; stdout: string }>((resolve) => {
      timer = setTimeout(() => resolve({ code: null, stdout: '' }), locateMs)
    })
    const r = await Promise.race([
      run(loginShell(base['SHELL']), [...LOCATE_SHELL_ARGS], probeEnv(base)).catch(() => ({
        code: null,
        stdout: '',
      })),
      late,
    ]).finally(() => clearTimeout(timer))
    // An interactive shell may end non-zero after printing (a profile's last command): the
    // markers decide.
    const said = readLocateOutput(r.stdout, base['HOME'])
    const folders = commonClaudeFolders(base['HOME'], said.npmPrefix).map((f) =>
      join(f, CLAUDE_BINARY),
    )
    return [...new Set([...(said.shell ? [said.shell] : []), ...folders])]
  }

  async function checkNow(): Promise<ClaudeCodeResult> {
    if (kept) {
      const again = await check(kept.path)
      if (again.ok) return set(again)
    }
    for (const file of await candidates()) {
      const c = await check(file)
      if (c.ok) {
        log('claude_code_found')
        return set(c)
      }
    }
    if (kept) remember(null) // the old file no longer answers and nothing else does
    log('claude_code_not_found')
    return { ok: false, why: 'not_found' }
  }

  // One change at a time: a check, a typed path and a chosen file run one after another, so a
  // search still running never overwrites or forgets a file the person just chose. A second
  // Re-check while one runs shares it.
  let tail: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = tail.then(fn, fn)
    tail = p.catch(() => undefined)
    return p
  }
  let checking: Promise<ClaudeCodeResult> | null = null
  /** A file the person named (typed or chosen) must be called `claude`: the page can't run any file. */
  const useNow = async (typed: string): Promise<ClaudeCodeResult> => {
    const file = expandHome(typed.trim(), base['HOME'])
    if (basename(file) !== CLAUDE_BINARY) return { ok: false, why: 'not_claude' }
    const c = await check(file)
    return c.ok ? set(c) : { ok: false, why: c.why }
  }
  const use = (typed: string): Promise<ClaudeCodeResult> => inTurn(() => useNow(typed))
  return {
    status: () => Promise.resolve(statusNow()),
    check() {
      checking ??= inTurn(checkNow).finally(() => {
        checking = null
      })
      return checking
    },
    use,
    async choose() {
      const file = await d.pick().catch(() => null)
      if (!file) return { ok: false, why: 'cancelled' }
      return use(file)
    },
    path: () => kept?.path ?? null,
  }
}
