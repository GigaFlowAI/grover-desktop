import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  lstatSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'
import { groupAlive, PTY_KILL_GRACE_MS } from './process-group'
import type { BaseEnv } from './pty-env'
import type { PtyOpen } from './pty-host-protocol'

// What an agent keeps outside its PTY's session folder (Claude Code: the transcript folder for the
// session's workspace and that workspace's entry in `.claude.json`) goes once the agent's process
// group is gone, and after a crash at the next launch. Where each allowed binary keeps its state
// on this computer is machine knowledge, so it lives here, one rule per binary (`PTY_LEFTOVERS`,
// a copy of the claude-code adapter's `leftovers`); this side removes only exact paths, and
// refuses any whose last part does not name the PTY's own id, so nothing of another project can
// match. A JSON file is read, changed and written back whole by temp file and rename; one
// missing, linked or unreadable is left as it is. Logs carry the event name only, never a path.

export type LeftoverLog = (event: string) => void

/** One entry in a JSON file the agent keeps, by its key path (`['projects', '/abs/path']`). */
export interface LeftoverEntry {
  readonly file: string
  readonly key: readonly string[]
}

/** What an agent keeps outside the session folder for one session: exact absolute paths only. */
export interface Leftovers {
  /** Folders the agent made for this session alone: each removed whole. */
  readonly dirs: readonly string[]
  /** Entries keyed by this session's workspace: each removed, the rest of its file kept. */
  readonly entries: readonly LeftoverEntry[]
}

/** What a rule reads: the session's workspace and the agent's environment. */
export interface LeftoverContext {
  readonly workspaceDir: string
  readonly env: BaseEnv
}

// The claude-code adapter's rule, copied: `CONFIG_HOME_ENV`, `PROJECT_NAME_MAX`,
// `projectFolderName` and `claudeLeftovers`' body are the adapter's (its `leftovers`) word for
// word, which the agent-session package's env parity spec checks.

/** Where the person keeps Claude Code's own state, when they set it (else under HOME). */
const CONFIG_HOME_ENV = 'CLAUDE_CONFIG_DIR'

/** Claude Code cuts a longer folder name and adds a hash; such a folder is left alone. */
const PROJECT_NAME_MAX = 200

/** Claude Code's folder under `projects/` for a working directory (null past the cut). */
function projectFolderName(dir: string): string | null {
  const name = dir.replace(/[^a-zA-Z0-9]/g, '-')
  return name.length > PROJECT_NAME_MAX ? null : name
}

/**
 * Claude Code's state for one working directory: its transcript folder under
 * `<state>/projects/` (every character but a letter or a digit becomes `-`), and the directory's
 * entry in `.claude.json` `projects`. `<state>` is CLAUDE_CONFIG_DIR when set (`.claude.json`
 * inside it), else `~/.claude` (and `~/.claude.json`).
 */
export function claudeLeftovers(at: LeftoverContext): Leftovers {
  const configHome = at.env[CONFIG_HOME_ENV] || undefined
  const home = at.env['HOME']
  const state = configHome ?? (home ? `${home}/.claude` : null)
  const globalFile = configHome
    ? `${configHome}/.claude.json`
    : home
      ? `${home}/.claude.json`
      : null
  if (!state || !globalFile || !at.workspaceDir.startsWith('/')) return { dirs: [], entries: [] }
  const folder = projectFolderName(at.workspaceDir)
  return {
    dirs: folder ? [`${state}/projects/${folder}`] : [],
    entries: [{ file: globalFile, key: ['projects', at.workspaceDir] }],
  }
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The launch sweep's other half for Claude Code: a PTY whose folder already went (a quit or a
 * crash after the folder's removal) still left its transcript folder and `.claude.json` entry.
 * Their names hold the PTY's workspace under `dir` exactly: `<state>/projects/` folders named
 * `<dir, encoded>-<uuid>-workspace`, and `projects` keys `<dir>/<uuid>/workspace`. Answers the
 * uuids found; nothing else matches.
 */
export function claudeOrphanIds(dir: string, env: BaseEnv): string[] {
  const probe = claudeLeftovers({ workspaceDir: `${dir}/x`, env })
  const entry = probe.entries[0]
  const projects = probe.dirs[0] ? dirname(probe.dirs[0]) : null
  const prefix = projectFolderName(dir)
  const ids = new Set<string>()
  if (projects && prefix) {
    const name = new RegExp(`^${prefix}-(${UUID})-workspace$`)
    let names: string[] = []
    try {
      names = readdirSync(projects)
    } catch {
      names = []
    }
    for (const n of names) {
      const m = name.exec(n)
      if (m?.[1]) ids.add(m[1])
    }
  }
  if (entry) {
    const key = new RegExp(`^${escapeRe(dir)}/(${UUID})/workspace$`)
    try {
      const parsed = JSON.parse(readFileSync(entry.file, 'utf8')) as { projects?: unknown }
      const at = parsed && typeof parsed === 'object' ? parsed.projects : undefined
      if (at && typeof at === 'object' && !Array.isArray(at))
        for (const k of Object.keys(at)) {
          const m = key.exec(k)
          if (m?.[1]) ids.add(m[1])
        }
    } catch {
      // missing or unreadable: nothing found there
    }
  }
  return [...ids]
}

/** Each allowed binary whose leftovers can be found by name after its PTY folder went. */
export const PTY_ORPHANS: Readonly<Record<string, (dir: string, env: BaseEnv) => string[]>> = {
  claude: claudeOrphanIds,
}

/** Each allowed binary that leaves state outside its folder, and where. */
export const PTY_LEFTOVERS: Readonly<Record<string, (at: LeftoverContext) => Leftovers>> = {
  claude: claudeLeftovers,
}

/** A path this side may remove for `sessionId`: absolute, normal, its last part naming the session. */
function ownPath(path: string, sessionId: string): boolean {
  return (
    sessionId.length >= 8 &&
    isAbsolute(path) &&
    normalize(path) === path &&
    !path.split('/').includes('..') &&
    // Claude Code spells every character but a letter or a digit as `-` in a folder's name.
    basename(path).includes(sessionId.replace(/[^a-zA-Z0-9]/g, '-'))
  )
}

/** How a JSON file was written, so a rewrite keeps everything but the removed entry as it was. */
function serializerFor(text: string, parsed: unknown): (v: unknown) => string {
  const tail = text.endsWith('\n') ? '\n' : ''
  for (const indent of [2, '\t', 4, 0] as const) {
    const write = (v: unknown): string => `${JSON.stringify(v, null, indent)}${tail}`
    if (write(parsed) === text) return write
  }
  return (v) => `${JSON.stringify(v, null, 2)}${tail}`
}

type Removed = 'removed' | 'absent' | 'left'

/** Removes one entry from a JSON file; the rest of the file is written back as it was. */
export function removeJsonEntry(e: LeftoverEntry, log: LeftoverLog): Removed {
  const parentKey = e.key.slice(0, -1)
  const last = e.key.at(-1)
  if (last === undefined) return 'left'
  // Another writer (the person's own Claude Code) may change the file meanwhile: a write goes in
  // only over the text it was made from, tried a few times.
  for (let attempt = 0; attempt < 3; attempt++) {
    let text: string
    let mode: number
    try {
      const st = lstatSync(e.file)
      if (!st.isFile()) {
        log('ags_leftover_json_not_a_file')
        return 'left'
      }
      mode = st.mode & 0o777
      text = readFileSync(e.file, 'utf8')
    } catch {
      return 'absent'
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      log('ags_leftover_json_unreadable')
      return 'left'
    }
    const isObject = (v: unknown): v is Record<string, unknown> =>
      !!v && typeof v === 'object' && !Array.isArray(v)
    let at: unknown = parsed
    for (const k of parentKey)
      at = isObject(at) && Object.prototype.hasOwnProperty.call(at, k) ? at[k] : undefined
    if (!isObject(at) || !Object.prototype.hasOwnProperty.call(at, last)) return 'absent'
    const write = serializerFor(text, parsed)
    delete at[last]
    const tmp = join(
      dirname(e.file),
      `.${basename(e.file)}.grover-${randomBytes(6).toString('hex')}`,
    )
    try {
      writeFileSync(tmp, write(parsed), { mode, flag: 'wx' })
      chmodSync(tmp, mode) // the umask narrows writeFileSync's mode: keep the file's own
      if (readFileSync(e.file, 'utf8') !== text) {
        unlinkSync(tmp)
        continue
      }
      renameSync(tmp, e.file)
      return 'removed'
    } catch {
      rmSync(tmp, { force: true })
      log('ags_leftover_json_write_failed')
      return 'left'
    }
  }
  log('ags_leftover_json_busy')
  return 'left'
}

/** One session folder: its id and its workspace's absolute path. */
export interface LeftoverSession {
  readonly id: string
  readonly workspaceDir: string
}

/**
 * Removes one session's leftovers. A folder must be absolute and its own name must hold the
 * session's id; an entry's key must end in exactly the session's workspace path. Anything else is
 * refused and logged, never removed.
 */
export function clearLeftovers(l: Leftovers, s: LeftoverSession, log: LeftoverLog): void {
  for (const dir of l.dirs) {
    if (!ownPath(dir, s.id)) {
      log('ags_leftover_refused')
      continue
    }
    try {
      // A link is not followed: only a real folder of that exact name goes.
      if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
        rmSync(dir, { recursive: true, force: true })
    } catch {
      log('ags_leftover_dir_failed')
    }
  }
  for (const e of l.entries) {
    if (!isAbsolute(e.file) || e.key.at(-1) !== s.workspaceDir || !s.workspaceDir.includes(s.id)) {
      log('ags_leftover_refused')
      continue
    }
    removeJsonEntry(e, log)
  }
}

/** How long a cleared agent's process group may take to go before its leftovers are removed. */
const GROUP_GONE_MS = PTY_KILL_GRACE_MS + 1_000

/** Settles once nothing of the group `pid` is left, or after `ms`. */
async function groupGone(pid: number, ms: number): Promise<void> {
  const until = Date.now() + ms
  while (groupAlive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 100))
}

/** One PTY as the bridge ran it: its id, binary, workspace, the agent's env and its pid. */
export interface LeftoverPty {
  readonly id: string
  readonly binary: string
  readonly workspaceDir: string
  readonly env: BaseEnv
  readonly pid: number
}

/** Clears one PTY's leftovers once its process group is gone; a binary with no rule has none. */
export async function clearPtyLeftovers(
  p: LeftoverPty,
  log: LeftoverLog,
  rules = PTY_LEFTOVERS,
  inUse: () => boolean = () => false,
): Promise<void> {
  const rule = Object.prototype.hasOwnProperty.call(rules, p.binary) ? rules[p.binary] : undefined
  if (!rule) return
  const l = rule({ workspaceDir: p.workspaceDir, env: p.env })
  await groupGone(p.pid, GROUP_GONE_MS)
  if (inUse()) return
  clearLeftovers(l, { id: p.id, workspaceDir: p.workspaceDir }, log)
}

/** A PTY folder's name as the bridge makes it (`randomUUID`): nothing else is a PTY's. */
const PTY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * The launch sweep's part (no PTY is live yet): the sessions under `dir` a crash or a quit left,
 * found by their folders there and, for a binary with an orphan rule, by the names of what it left
 * outside them (a folder removed before its leftovers were). Which binary ran in each is not
 * known, so every rule's leftovers for that session's workspace go, read from this computer's own
 * env. Answers how many sessions it cleared.
 */
export function clearOrphanLeftovers(
  dir: string,
  ids: readonly string[],
  base: BaseEnv,
  log: LeftoverLog,
  rules = PTY_LEFTOVERS,
  orphans = PTY_ORPHANS,
): number {
  const own = new Set(ids.filter((id) => PTY_ID.test(id)))
  for (const find of Object.values(orphans))
    for (const id of find(dir, base)) if (PTY_ID.test(id)) own.add(id)
  for (const id of own) {
    const workspaceDir = join(dir, id, 'workspace')
    for (const rule of Object.values(rules))
      clearLeftovers(rule({ workspaceDir, env: base }), { id, workspaceDir }, log)
  }
  return own.size
}

/** How the bridge clears one PTY's leftovers: always before its folder is removed. */
export interface PtyLeftoverClear {
  /** At once (a quit, which removes the folder right after): the agent was just killed. */
  now(open: PtyOpen): void
  /**
   * Once the PTY's process group is gone (an exit); the folder is removed after. `inUse` is asked
   * after that wait: a kept folder another PTY of the same session works in keeps its state.
   */
  whenGone(open: PtyOpen, pid: number, inUse?: () => boolean): Promise<void>
}

/**
 * The PTY as the bridge opened it: its cwd is `<dir>/<id>/workspace`, or a kept session folder
 * `~/.grover/sessions/<session>`, whose own name is the id its leftovers carry; its binary
 * is the file's name.
 */
const leftoverPty = (open: PtyOpen, pid: number): LeftoverPty => ({
  id: basename(open.cwd) === 'workspace' ? basename(dirname(open.cwd)) : basename(open.cwd),
  binary: basename(open.file),
  workspaceDir: open.cwd,
  env: open.env,
  pid,
})

export function ptyLeftovers(log: LeftoverLog, rules = PTY_LEFTOVERS): PtyLeftoverClear {
  return {
    now(open) {
      const p = leftoverPty(open, 0)
      const rule = Object.prototype.hasOwnProperty.call(rules, p.binary) ? rules[p.binary] : null
      if (!rule) return
      clearLeftovers(rule({ workspaceDir: p.workspaceDir, env: p.env }), p, log)
    },
    whenGone: (open, pid, inUse) => clearPtyLeftovers(leftoverPty(open, pid), log, rules, inUse),
  }
}
