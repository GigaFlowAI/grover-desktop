import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPtyFolders } from './pty-folders'
import {
  claudeLeftovers,
  clearLeftovers,
  claudeOrphanIds,
  clearOrphanLeftovers,
  clearPtyLeftovers,
  ptyLeftovers,
  removeJsonEntry,
} from './pty-leftovers'

// What an agent keeps outside its PTY's folder for one session goes once it has exited, and after
// a crash at the next launch: for Claude Code, the
// transcript folder for the session's workspace and that workspace's entry in `.claude.json`.
// Only that: another project's transcript and entry, the account and the settings all stay, and
// a `.claude.json` that can't be read is left exactly as it was.

const ID = '3f2a9c1e-7b4d-4e8a-9c21-5d6e7f809a1b'
const OTHER_ID = '9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d'

/** Claude Code's folder name for a working directory: every non-alphanumeric becomes `-`. */
const encoded = (dir: string): string => dir.replace(/[^a-zA-Z0-9]/g, '-')

let root = ''
let home = ''
let sessions = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ags-leftovers-'))
  home = join(root, 'home', 'dana')
  sessions = join(root, 'app', 'Grover Data', 'agent-ptys')
  mkdirSync(home, { recursive: true })
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const OTHER_PROJECT = '/Users/dana/work/crew-board'

/** A home as Claude Code leaves it: this session's state, another project's, the account. */
function plantHome(stateDir: string, globalFile: string, workspaceDir: string): string {
  for (const dir of [workspaceDir, OTHER_PROJECT]) {
    const folder = join(stateDir, 'projects', encoded(dir))
    mkdirSync(join(folder, 'memory'), { recursive: true })
    writeFileSync(join(folder, 's-1.jsonl'), '{"type":"user"}\n')
  }
  mkdirSync(join(stateDir, 'projects', encoded(OTHER_PROJECT) + '-old'), { recursive: true })
  const text = `${JSON.stringify(
    {
      numStartups: 41,
      theme: 'dark',
      oauthAccount: { emailAddress: 'dana@example.com' },
      projects: {
        [OTHER_PROJECT]: { hasTrustDialogAccepted: true, history: [{ display: 'fix it' }] },
        [workspaceDir]: { hasTrustDialogAccepted: false, allowedTools: [] },
      },
      userID: 'u-41',
    },
    null,
    2,
  )}\n`
  writeFileSync(globalFile, text, { mode: 0o600 })
  chmodSync(globalFile, 0o600)
  return text
}

/** What `.claude.json` must hold after: the same bytes, the one entry gone. */
function without(text: string, key: string): string {
  const v = JSON.parse(text) as { projects: Record<string, unknown> }
  delete v.projects[key]
  return `${JSON.stringify(v, null, 2)}\n`
}

describe('the developer, 2026-12-16: a stopped session leaves nothing of itself in Claude Code’s state', () => {
  it('its transcript folder and its .claude.json entry go; another project, the account and the file’s mode stay', () => {
    const workspaceDir = join(sessions, ID, 'workspace')
    const globalFile = join(home, '.claude.json')
    const text = plantHome(join(home, '.claude'), globalFile, workspaceDir)
    const logs: string[] = []
    const l = claudeLeftovers({ workspaceDir, env: { HOME: home } })
    expect(l.dirs).toEqual([join(home, '.claude', 'projects', encoded(workspaceDir))])
    clearLeftovers(l, { id: ID, workspaceDir }, (e) => logs.push(e))

    expect(existsSync(join(home, '.claude', 'projects', encoded(workspaceDir)))).toBe(false)
    expect(readdirSync(join(home, '.claude', 'projects')).sort()).toEqual(
      [encoded(OTHER_PROJECT), encoded(OTHER_PROJECT) + '-old'].sort(),
    )
    expect(
      readFileSync(join(home, '.claude', 'projects', encoded(OTHER_PROJECT), 's-1.jsonl'), 'utf8'),
    ).toBe('{"type":"user"}\n')
    expect(readFileSync(globalFile, 'utf8')).toBe(without(text, workspaceDir))
    expect(statSync(globalFile).mode & 0o777).toBe(0o600)
    expect(readdirSync(home).sort()).toEqual(['.claude', '.claude.json'])
    expect(logs).toEqual([])
  })

  it('with CLAUDE_CONFIG_DIR set, its state there goes and the home’s own ~/.claude is not touched', () => {
    const workspaceDir = join(sessions, ID, 'workspace')
    const config = join(root, 'claude-state')
    mkdirSync(config, { recursive: true })
    const inConfig = plantHome(config, join(config, '.claude.json'), workspaceDir)
    const inHome = plantHome(join(home, '.claude'), join(home, '.claude.json'), workspaceDir)
    const l = claudeLeftovers({
      workspaceDir,
      env: { HOME: home, CLAUDE_CONFIG_DIR: config },
    })
    clearLeftovers(l, { id: ID, workspaceDir }, () => undefined)

    expect(existsSync(join(config, 'projects', encoded(workspaceDir)))).toBe(false)
    expect(readFileSync(join(config, '.claude.json'), 'utf8')).toBe(without(inConfig, workspaceDir))
    expect(existsSync(join(home, '.claude', 'projects', encoded(workspaceDir)))).toBe(true)
    expect(readFileSync(join(home, '.claude.json'), 'utf8')).toBe(inHome)
  })

  it('a .claude.json that does not parse is left byte for byte; only the event name is logged', () => {
    const workspaceDir = join(sessions, ID, 'workspace')
    const globalFile = join(home, '.claude.json')
    plantHome(join(home, '.claude'), globalFile, workspaceDir)
    const broken = `{"projects": {"${workspaceDir}": {}},`
    writeFileSync(globalFile, broken)
    const logs: string[] = []
    const l = claudeLeftovers({ workspaceDir, env: { HOME: home } })
    clearLeftovers(l, { id: ID, workspaceDir }, (e) => logs.push(e))
    expect(readFileSync(globalFile, 'utf8')).toBe(broken)
    expect(logs).toEqual(['ags_leftover_json_unreadable'])
    expect(logs.join(' ')).not.toContain(home)
    // The transcript folder is the session's own either way.
    expect(existsSync(join(home, '.claude', 'projects', encoded(workspaceDir)))).toBe(false)
  })

  it('a missing .claude.json is not made; a linked one is not followed', () => {
    const workspaceDir = join(sessions, ID, 'workspace')
    const globalFile = join(home, '.claude.json')
    const entry = { file: globalFile, key: ['projects', workspaceDir] }
    expect(removeJsonEntry(entry, () => undefined)).toBe('absent')
    expect(existsSync(globalFile)).toBe(false)

    const real = join(root, 'real.json')
    const text = `${JSON.stringify({ projects: { [workspaceDir]: {} } }, null, 2)}\n`
    writeFileSync(real, text)
    symlinkSync(real, globalFile)
    const logs: string[] = []
    expect(removeJsonEntry(entry, (e) => logs.push(e))).toBe('left')
    expect(readFileSync(real, 'utf8')).toBe(text)
    expect(logs).toEqual(['ags_leftover_json_not_a_file'])
  })

  it('a path that does not name this session is refused, whatever the adapter said', () => {
    const workspaceDir = join(sessions, ID, 'workspace')
    const globalFile = join(home, '.claude.json')
    const text = plantHome(join(home, '.claude'), globalFile, workspaceDir)
    const other = join(home, '.claude', 'projects', encoded(OTHER_PROJECT))
    const logs: string[] = []
    clearLeftovers(
      {
        dirs: [other, join(home, '.claude'), `${join(home, '.claude', 'projects')}/../${ID}`],
        entries: [{ file: globalFile, key: ['projects', OTHER_PROJECT] }],
      },
      { id: ID, workspaceDir },
      (e) => logs.push(e),
    )
    expect(existsSync(other)).toBe(true)
    expect(readFileSync(globalFile, 'utf8')).toBe(text)
    expect(logs).toEqual(Array(4).fill('ags_leftover_refused'))
  })
})

describe('the developer, 2026-12-16: after a crash, the next launch clears the orphans’ leftovers', () => {
  it('each crashed session’s transcript folder and entry go with its folder; another project and a stray folder stay', () => {
    const workspaces = [ID, OTHER_ID].map((id) => join(sessions, id, 'workspace'))
    const stray = join(sessions, 'notes', 'workspace')
    const globalFile = join(home, '.claude.json')
    const text = plantHome(join(home, '.claude'), globalFile, workspaces[0] ?? '')
    for (const w of [...workspaces, stray]) {
      mkdirSync(w, { recursive: true })
      mkdirSync(join(home, '.claude', 'projects', encoded(w)), { recursive: true })
    }
    const v = JSON.parse(text) as { projects: Record<string, unknown> }
    v.projects[workspaces[1] ?? ''] = { hasTrustDialogAccepted: false }
    v.projects[stray] = { hasTrustDialogAccepted: true }
    writeFileSync(globalFile, `${JSON.stringify(v, null, 2)}\n`)

    const logs: string[] = []
    const read = clearOrphanLeftovers(sessions, readdirSync(sessions), { HOME: home }, (e) =>
      logs.push(e),
    )
    expect(read).toBe(2)
    expect(createPtyFolders(sessions).sweep(new Set())).toBe(3)
    expect(readdirSync(sessions)).toEqual([])
    for (const w of workspaces)
      expect(existsSync(join(home, '.claude', 'projects', encoded(w)))).toBe(false)
    expect(existsSync(join(home, '.claude', 'projects', encoded(stray)))).toBe(true)
    expect(existsSync(join(home, '.claude', 'projects', encoded(OTHER_PROJECT)))).toBe(true)
    const after = JSON.parse(readFileSync(globalFile, 'utf8')) as {
      projects: Record<string, unknown>
      oauthAccount: unknown
    }
    expect(Object.keys(after.projects).sort()).toEqual([OTHER_PROJECT, stray].sort())
    expect(after.oauthAccount).toEqual({ emailAddress: 'dana@example.com' })
    expect(logs).toEqual([])
  })

  it('a session whose folder already went is found by its transcript folder’s and entry’s names: exact prefix and uuid only', () => {
    const gone = join(sessions, ID, 'workspace') // its PTY folder was removed before its leftovers
    const keyOnly = join(sessions, OTHER_ID, 'workspace') // only its .claude.json entry is left
    const globalFile = join(home, '.claude.json')
    const text = plantHome(join(home, '.claude'), globalFile, gone)
    const v = JSON.parse(text) as { projects: Record<string, unknown> }
    v.projects[keyOnly] = { hasTrustDialogAccepted: false }
    writeFileSync(globalFile, `${JSON.stringify(v, null, 2)}\n`)
    const projects = join(home, '.claude', 'projects')
    // Near misses: another app's folder with a uuid, no uuid, a suffix after workspace.
    const nearMisses = [
      encoded(join(root, 'app', 'Other Data', 'agent-ptys', ID, 'workspace')),
      `${encoded(sessions)}-notes-workspace`,
      `${encoded(join(sessions, OTHER_ID, 'workspace'))}-old`,
    ]
    for (const n of nearMisses) mkdirSync(join(projects, n), { recursive: true })

    expect(claudeOrphanIds(sessions, { HOME: home }).sort()).toEqual([ID, OTHER_ID].sort())
    const logs: string[] = []
    expect(clearOrphanLeftovers(sessions, [], { HOME: home }, (e) => logs.push(e))).toBe(2)
    expect(existsSync(join(projects, encoded(gone)))).toBe(false)
    for (const n of nearMisses) expect(existsSync(join(projects, n))).toBe(true)
    expect(existsSync(join(projects, encoded(OTHER_PROJECT)))).toBe(true)
    const after = JSON.parse(readFileSync(globalFile, 'utf8')) as {
      projects: Record<string, unknown>
    }
    expect(Object.keys(after.projects)).toEqual([OTHER_PROJECT])
    expect(logs).toEqual([])
  })
})

describe('the developer, 2026-12-16: a PTY that ended leaves nothing of itself in Claude Code’s state', () => {
  const opened = (file: string) => ({
    file,
    args: [],
    env: { HOME: home },
    cwd: join(sessions, ID, 'workspace'),
    size: { cols: 80, rows: 24 },
    signals: [],
  })

  it('its leftovers go once its process group is gone, and at once at a quit', async () => {
    const open = opened('/Users/dana/.local/bin/claude')
    const globalFile = join(home, '.claude.json')
    const text = plantHome(join(home, '.claude'), globalFile, open.cwd)
    const logs: string[] = []
    const clear = ptyLeftovers((e) => logs.push(e))
    // A pid of no live group: the group's wait is over at once.
    await clear.whenGone(open, 0)
    expect(existsSync(join(home, '.claude', 'projects', encoded(open.cwd)))).toBe(false)
    expect(readFileSync(globalFile, 'utf8')).toBe(without(text, open.cwd))
    plantHome(join(home, '.claude'), globalFile, open.cwd)
    clear.now(open)
    expect(existsSync(join(home, '.claude', 'projects', encoded(open.cwd)))).toBe(false)
    expect(readFileSync(globalFile, 'utf8')).toBe(without(text, open.cwd))
    expect(logs).toEqual([])
  })

  it('a session in its kept Grover-home folder leaves nothing in Claude Code’s state either, its folder kept', () => {
    const kept = join(home, '.grover', 'sessions', 'as_3f2b1c0d-4e5f-4a6b-8c7d-9e0f1a2b3c4d')
    const open = { ...opened('/Users/dana/.local/bin/claude'), cwd: kept }
    const globalFile = join(home, '.claude.json')
    const text = plantHome(join(home, '.claude'), globalFile, open.cwd)
    const logs: string[] = []
    ptyLeftovers((e) => logs.push(e)).now(open)
    expect(existsSync(join(home, '.claude', 'projects', encoded(open.cwd)))).toBe(false)
    expect(readFileSync(globalFile, 'utf8')).toBe(without(text, open.cwd))
    expect(logs).toEqual([])
  })

  it('a binary with no rule leaves everything', async () => {
    const open = opened('/bin/sh')
    const globalFile = join(home, '.claude.json')
    const text = plantHome(join(home, '.claude'), globalFile, open.cwd)
    await clearPtyLeftovers(
      { id: ID, binary: 'sh', workspaceDir: open.cwd, env: open.env, pid: 0 },
      () => undefined,
    )
    expect(existsSync(join(home, '.claude', 'projects', encoded(open.cwd)))).toBe(true)
    expect(readFileSync(globalFile, 'utf8')).toBe(text)
  })
})
