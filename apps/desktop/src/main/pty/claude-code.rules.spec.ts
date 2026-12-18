import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  LOCATE_END,
  LOCATE_MID,
  LOCATE_SHELL_ARGS,
  LOCATE_START,
  checkClaude,
  commonClaudeFolders,
  createClaudeCode,
  expandHome,
  fileClaudeStore,
  memoryClaudeStore,
  readLocateOutput,
} from './claude-code'
import { createAllowList, type Run } from './pty-allow-list'

// Claude Code is found in setup and remembered on this
// computer; Start's probe and the spawn only read what was remembered. Made-up people and paths.

const HOME = '/Users/avery'
const said = (shell: string, npm = ''): string =>
  `motd\n${LOCATE_START}\n${shell}\n${LOCATE_MID}\n${npm}\n${LOCATE_END}\n`
const CLAUDE_SAYS = { code: 0, stdout: '2.0.14 (Claude Code)\n' }

/** A run that answers from a table by file and records each command. */
const recorder = (answers: Record<string, { code: number | null; stdout: string }>) => {
  const runs: Array<{ file: string; args: readonly string[]; env: Record<string, string> }> = []
  const run: Run = (file, args, env) => {
    runs.push({ file, args, env })
    return Promise.resolve(answers[file] ?? { code: 127, stdout: '' })
  }
  return { runs, run }
}

describe('where setup looks for Claude Code', () => {
  it('one interactive login shell asks `command -v claude` and npm’s prefix', () => {
    expect(LOCATE_SHELL_ARGS.slice(0, 3)).toEqual(['-i', '-l', '-c'])
    expect(LOCATE_SHELL_ARGS[3]).toContain('command -v claude')
    expect(LOCATE_SHELL_ARGS[3]).toContain('npm prefix -g')
  })

  it('reads a path, an alias and the npm prefix between the markers only', () => {
    expect(readLocateOutput(said('/opt/homebrew/bin/claude', '/opt/homebrew'), HOME)).toEqual({
      shell: '/opt/homebrew/bin/claude',
      npmPrefix: '/opt/homebrew',
    })
    expect(readLocateOutput(said(`alias claude='~/.claude/local/claude'`), HOME)).toEqual({
      shell: '/Users/avery/.claude/local/claude',
      npmPrefix: null,
    })
    expect(readLocateOutput(said('alias claude=/Users/avery/bin/claude'), HOME).shell).toBe(
      '/Users/avery/bin/claude',
    )
    // A shell function or a builtin name is no path; a cut-off print is nothing.
    expect(readLocateOutput(said('claude'), HOME).shell).toBeNull()
    expect(readLocateOutput(`${LOCATE_START}\n/x/claude\n`, HOME)).toEqual({
      shell: null,
      npmPrefix: null,
    })
  })

  it('the usual folders, in order, with npm’s global bin last', () => {
    expect(commonClaudeFolders(HOME, '/Users/avery/.npm-global')).toEqual([
      '/Users/avery/.local/bin',
      '/Users/avery/.claude/local',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/Users/avery/.npm-global/bin',
    ])
    expect(commonClaudeFolders(undefined, '/usr/local')).toEqual([
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ])
  })

  it('`~/` is this computer’s home', () => {
    expect(expandHome('~/.local/bin/claude', HOME)).toBe('/Users/avery/.local/bin/claude')
    expect(expandHome('/usr/local/bin/claude', HOME)).toBe('/usr/local/bin/claude')
    expect(expandHome('$HOME/.claude/local/claude', HOME)).toBe('/Users/avery/.claude/local/claude')
  })
})

describe('a file is Claude Code when it runs and says so', () => {
  const base = { HOME, PATH: '/usr/bin:/bin', SHELL: '/bin/zsh', ANTHROPIC_API_KEY: 'sk-x' }
  const file = '/Users/avery/.nvm/versions/node/v22.1.0/bin/claude'

  it('runs only `<file> --version`, its folder first on PATH (a node script finds node), no secrets', async () => {
    const { runs, run } = recorder({ [file]: CLAUDE_SAYS })
    expect(await checkClaude(file, { base, run, runs: () => true })).toEqual({
      ok: true,
      path: file,
      version: '2.0.14',
    })
    expect(runs).toEqual([
      {
        file,
        args: ['--version'],
        env: {
          HOME,
          SHELL: '/bin/zsh',
          PATH: '/Users/avery/.nvm/versions/node/v22.1.0/bin:/usr/bin:/bin',
        },
      },
    ])
  })

  it('with the login PATH, the check sees the PATH the PTY gives (an nvm node)', async () => {
    const { runs, run } = recorder({ [file]: CLAUDE_SAYS })
    const login = '/Users/avery/.volta/bin:/usr/bin:/bin'
    expect(await checkClaude(file, { base, run, runs: () => true, path: login })).toMatchObject({
      ok: true,
    })
    expect(runs[0]?.env['PATH']).toBe(`/Users/avery/.nvm/versions/node/v22.1.0/bin:${login}`)
  })

  it('no file, a relative path, a failed run, or another program is refused, with why', async () => {
    const { run } = recorder({ [file]: { code: 0, stdout: 'v1.2.3\n' } })
    const o = { base, run, runs: (f: string) => f === file }
    expect(await checkClaude('/nowhere/claude', o)).toEqual({ ok: false, why: 'not_found' })
    expect(await checkClaude('bin/claude', o)).toEqual({ ok: false, why: 'not_found' })
    expect(await checkClaude(file, o)).toEqual({ ok: false, why: 'not_claude' })
    const failing = recorder({ [file]: { code: 1, stdout: '2.0.14 (Claude Code)' } })
    expect(await checkClaude(file, { ...o, run: failing.run })).toEqual({
      ok: false,
      why: 'not_found',
    })
  })
})

describe('check, use, choose', () => {
  const base = { HOME, PATH: '/usr/bin:/bin', SHELL: '/bin/zsh' }
  const local = '/Users/avery/.local/bin/claude'
  const brew = '/opt/homebrew/bin/claude'

  it('the login shell’s answer comes first and is remembered', async () => {
    const { runs, run } = recorder({
      '/bin/zsh': { code: 1, stdout: said(brew, '/opt/homebrew') },
      [brew]: CLAUDE_SAYS,
      [local]: CLAUDE_SAYS,
    })
    const store = memoryClaudeStore()
    const c = createClaudeCode({
      store,
      pick: () => Promise.resolve(null),
      base,
      run,
      runs: () => true,
    })
    expect(await c.status()).toEqual({ state: 'not_set_up' })
    expect(c.path()).toBeNull()
    expect(await c.check()).toEqual({
      ok: true,
      status: { state: 'set', path: brew, version: '2.0.14' },
    })
    expect(store.read()).toEqual({ path: brew, version: '2.0.14' })
    expect(c.path()).toBe(brew)
    expect(runs.map((r) => r.file)).toEqual(['/bin/zsh', brew])
  })

  it('a login shell that times out or finds nothing still leaves the usual folders', async () => {
    const { runs, run } = recorder({ [local]: CLAUDE_SAYS })
    const c = createClaudeCode({
      store: memoryClaudeStore(),
      pick: () => Promise.resolve(null),
      base,
      run,
      runs: (f) => f === local,
    })
    expect(await c.check()).toMatchObject({ ok: true, status: { path: local } })
    expect(runs.map((r) => r.file)).toEqual(['/bin/zsh', local])
  })

  it('a remembered file that still answers is kept; one that stopped is replaced, or forgotten', async () => {
    const answers: Record<string, { code: number | null; stdout: string }> = {
      [local]: { code: 0, stdout: '2.1.0 (Claude Code)' },
    }
    const { runs, run } = recorder(answers)
    const store = memoryClaudeStore({ path: local, version: '2.0.14' })
    let present = new Set([local])
    const c = createClaudeCode({
      store,
      pick: () => Promise.resolve(null),
      base,
      run,
      runs: (f) => present.has(f),
    })
    expect(await c.check()).toMatchObject({ ok: true, status: { version: '2.1.0' } })
    expect(runs.map((r) => r.file)).toEqual([local]) // no search while it answers
    present = new Set([brew])
    answers[brew] = CLAUDE_SAYS
    expect(await c.check()).toMatchObject({ ok: true, status: { path: brew } })
    present = new Set()
    expect(await c.check()).toEqual({ ok: false, why: 'not_found' })
    expect(store.read()).toBeNull()
    expect(await c.status()).toEqual({ state: 'not_set_up' })
  })

  it('a typed path or a chosen file is checked the same way; only one that answers is remembered', async () => {
    const mine = '/Users/avery/tools/claude'
    const { run } = recorder({
      [mine]: CLAUDE_SAYS,
      '/Users/avery/tools/other': { code: 0, stdout: '1.0.0' },
    })
    const store = memoryClaudeStore()
    let picked: string | null = null
    const c = createClaudeCode({
      store,
      pick: () => Promise.resolve(picked),
      base,
      run,
      runs: () => true,
    })
    expect(await c.use('~/tools/other')).toEqual({ ok: false, why: 'not_claude' })
    expect(await c.choose()).toEqual({ ok: false, why: 'cancelled' })
    expect(store.writes).toBe(0)
    expect(await c.use(' ~/tools/claude ')).toMatchObject({ ok: true, status: { path: mine } })
    picked = mine
    expect(await c.choose()).toMatchObject({ ok: true, status: { path: mine } })
  })

  it('a typed or chosen file must be called claude; any other file is refused unrun', async () => {
    const { runs, run } = recorder({ '/Users/avery/bin/tool': CLAUDE_SAYS })
    const c = createClaudeCode({
      store: memoryClaudeStore(),
      pick: () => Promise.resolve('/Users/avery/bin/tool'),
      base,
      run,
      runs: () => true,
    })
    expect(await c.use('/Users/avery/bin/tool')).toEqual({ ok: false, why: 'not_claude' })
    expect(await c.choose()).toEqual({ ok: false, why: 'not_claude' })
    expect(runs).toEqual([])
  })

  it('the check uses the login PATH the PTY will give', async () => {
    const { runs, run } = recorder({ [local]: CLAUDE_SAYS })
    const c = createClaudeCode({
      store: memoryClaudeStore({ path: local, version: '2.0.14' }),
      pick: () => Promise.resolve(null),
      base,
      run,
      runs: () => true,
      loginPath: () => Promise.resolve('/Users/avery/.volta/bin:/usr/bin'),
    })
    await c.check()
    expect(runs[0]?.env['PATH']).toBe('/Users/avery/.local/bin:/Users/avery/.volta/bin:/usr/bin')
  })

  it('a login shell that never ends gives up at the deadline; the folders are still tried', async () => {
    const runs: string[] = []
    const run: Run = (file) => {
      runs.push(file)
      return file === '/bin/zsh' ? new Promise(() => undefined) : Promise.resolve(CLAUDE_SAYS)
    }
    const c = createClaudeCode({
      store: memoryClaudeStore(),
      pick: () => Promise.resolve(null),
      base,
      run,
      runs: (f) => f === local,
      locateMs: 10,
    })
    expect(await c.check()).toMatchObject({ ok: true, status: { path: local } })
    expect(runs).toEqual(['/bin/zsh', local])
  })

  it('a file chosen while a check runs is kept; the check never overwrites or forgets it', async () => {
    const mine = '/Users/avery/tools/claude'
    const shell: { done?: (r: { code: number | null; stdout: string }) => void } = {}
    const run: Run = (file) =>
      file === '/bin/zsh'
        ? new Promise((r) => {
            shell.done = r
          })
        : Promise.resolve(file === mine || file === brew ? CLAUDE_SAYS : { code: 127, stdout: '' })
    const store = memoryClaudeStore()
    const c = createClaudeCode({
      store,
      pick: () => Promise.resolve(null),
      base,
      run,
      runs: (f) => f === mine || f === brew,
      locateMs: 60_000,
    })
    const checking = c.check()
    const using = c.use(mine)
    for (let i = 0; i < 50 && !shell.done; i++) await Promise.resolve()
    expect(shell.done).toBeDefined()
    shell.done?.({ code: 0, stdout: said(brew) })
    expect(await checking).toMatchObject({ ok: true, status: { path: brew } })
    // The typed path runs after the check, so the person's choice is what stays.
    expect(await using).toMatchObject({ ok: true, status: { path: mine } })
    expect(store.read()).toEqual({ path: mine, version: '2.0.14' })
  })

  it('concurrent checks share one search', async () => {
    const { runs, run } = recorder({ [local]: CLAUDE_SAYS })
    const c = createClaudeCode({
      store: memoryClaudeStore(),
      pick: () => Promise.resolve(null),
      base,
      run,
      runs: (f) => f === local,
    })
    await Promise.all([c.check(), c.check(), c.check()])
    expect(runs.filter((r) => r.file === '/bin/zsh')).toHaveLength(1)
  })
})

describe('remembered on this computer only', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'claude-code-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('a small file in the app’s folder, readable only by this user; unreadable is not set up', () => {
    const file = join(dir, 'claude-code.json')
    const store = fileClaudeStore(file)
    expect(store.read()).toBeNull()
    store.write({ path: '/Users/avery/.local/bin/claude', version: '2.0.14' })
    expect(store.read()).toEqual({ path: '/Users/avery/.local/bin/claude', version: '2.0.14' })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      v: 1,
      path: '/Users/avery/.local/bin/claude',
      version: '2.0.14',
    })
    store.write(null)
    expect(existsSync(file)).toBe(false)
    writeFileSync(file, '{"v":1,"path":3}')
    expect(store.read()).toBeNull()
    writeFileSync(file, '{"v":1,"path":"bin/claude","version":"2.0.14"}')
    expect(store.read()).toBeNull() // a relative path is never used
  })

  it('a leftover half-written file never keeps a looser mode', () => {
    const file = join(dir, 'claude-code.json')
    writeFileSync(`${file}.next`, 'x', { mode: 0o644 })
    fileClaudeStore(file).write({ path: '/Users/avery/.local/bin/claude', version: '2.0.14' })
    expect(statSync(file).mode & 0o777).toBe(0o600)
  })
})

describe('Start’s probe and the spawn only read what setup remembered', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'claude-probe-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const tool = (folder: string): string => {
    mkdirSync(folder, { recursive: true })
    const file = join(folder, 'claude')
    writeFileSync(file, '#!/bin/sh\necho "2.0.14 (Claude Code)"\n')
    chmodSync(file, 0o755)
    return file
  }

  it('nothing remembered: probe says needsSetup and runs nothing, even with claude on the login PATH', async () => {
    tool(join(dir, 'bin'))
    const { runs, run } = recorder({})
    const list = createAllowList({
      names: ['claude'],
      login: { path: () => Promise.resolve(join(dir, 'bin')) },
      run,
      setUp: { claude: () => null },
    })
    expect(await list.probe('claude')).toEqual({ found: false, needsSetup: true })
    expect(await list.resolve('claude')).toBeNull()
    expect(runs).toEqual([])
  })

  it('remembered: probe and resolve use that file; the agent’s PATH has its folder first', async () => {
    const file = tool(join(dir, 'tools'))
    const { runs, run } = recorder({ [file]: CLAUDE_SAYS })
    const list = createAllowList({
      names: ['claude'],
      login: { path: () => Promise.resolve('/usr/bin:/bin') },
      base: { HOME, PATH: '/usr/bin' },
      run,
      setUp: { claude: () => file },
    })
    expect(await list.probe('claude')).toEqual({ found: true, version: '2.0.14' })
    expect(await list.resolve('claude')).toBe(file)
    expect(await list.path()).toBe(`${join(dir, 'tools')}:/usr/bin:/bin`)
    expect(runs[0]?.env['PATH']).toBe(`${join(dir, 'tools')}:/usr/bin:/bin`)
  })

  it('a login shell that gave no PATH: the app’s own, with the remembered folder first', async () => {
    const file = tool(join(dir, 'tools'))
    const list = createAllowList({
      names: ['claude'],
      login: { path: () => Promise.resolve(null) },
      base: { PATH: '/usr/bin:/bin' },
      setUp: { claude: () => file },
    })
    expect(await list.path()).toBe(`${join(dir, 'tools')}:/usr/bin:/bin`)
  })

  it('a remembered file that is gone sends the person to setup (no search), and its spawn is refused', async () => {
    const list = createAllowList({
      names: ['claude'],
      login: { path: () => Promise.resolve(join(dir, 'bin')) },
      setUp: { claude: () => join(dir, 'gone', 'claude') },
    })
    tool(join(dir, 'bin'))
    expect(await list.probe('claude')).toEqual({ found: false, needsSetup: true })
    expect(await list.resolve('claude')).toBeNull()
  })
})
