import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  allowedBinaries,
  createAllowList,
  findOnPath,
  loginPath,
  pathBetweenMarkers,
  PATH_END,
  PATH_START,
  PTY_BINARIES,
  PTY_TEST_SHELL,
  versionOf,
  type Run,
} from './pty-allow-list'
import { bridgeUnderTest, planFor, type BridgeUnderTest } from './testing'

// Which binaries a PTY may run: the allow-list, the login PATH it is found on, and `probe`'s one
// command, `<path> --version`.

const GRANT = 'q3J9vB0xL2mN7pR4sT6uW8yZ1aC3eG5iK7oQ9dF2hJ4'
let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pty-allow-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const tool = (folder: string, name: string, mode = 0o755): string => {
  mkdirSync(folder, { recursive: true })
  const file = join(folder, name)
  writeFileSync(file, '#!/bin/sh\necho "2.0.14 (Claude Code)"\n')
  chmodSync(file, mode)
  return file
}

/** A run that records each command and answers from a table by file. */
const recorder = (answers: Record<string, { code: number | null; stdout: string }>) => {
  const runs: Array<{ file: string; args: readonly string[]; env: Record<string, string> }> = []
  const run: Run = (file, args, env) => {
    runs.push({ file, args, env })
    return Promise.resolve(answers[file] ?? { code: 127, stdout: '' })
  }
  return { runs, run }
}

describe('only allow-listed binaries run, found on the login PATH', () => {
  it('every build allows claude; the test shell only in dev and test builds', () => {
    expect(PTY_BINARIES).toEqual(['claude'])
    expect(allowedBinaries({ testShell: false })).toEqual(['claude'])
    expect(allowedBinaries({ testShell: true })).toEqual(['claude', PTY_TEST_SHELL])
  })

  it('the login PATH is read once from an interactive login shell (so zsh reads .zshrc) and kept for a while', async () => {
    const { runs, run } = recorder({
      '/bin/zsh': {
        code: 1, // an interactive profile may end non-zero; the markers decide
        stdout: `motd line\n${PATH_START}/Users/h/.local/bin:/opt/homebrew/bin:/usr/bin${PATH_END}\n`,
      },
    })
    let now = 0
    const login = loginPath({
      base: { SHELL: '/bin/zsh', HOME: '/h', PATH: '/usr/bin', SECRET: 'x' },
      run,
      now: () => now,
      ttlMs: 1000,
    })
    expect(await login.path()).toBe('/Users/h/.local/bin:/opt/homebrew/bin:/usr/bin')
    expect(await login.path()).toBe('/Users/h/.local/bin:/opt/homebrew/bin:/usr/bin')
    expect(runs).toHaveLength(1)
    expect(runs[0]?.args.slice(0, 3)).toEqual(['-i', '-l', '-c'])
    expect(runs[0]?.env).toEqual({ HOME: '/h', PATH: '/usr/bin', SHELL: '/bin/zsh' })
    now = 2000
    await login.path()
    expect(runs).toHaveLength(2)
  })

  it('a shell that is not an absolute path is replaced by /bin/sh; a failed read is no PATH', async () => {
    const { runs, run } = recorder({})
    const login = loginPath({ base: { SHELL: 'zsh' }, run })
    expect(await login.path()).toBeNull()
    expect(runs[0]?.file).toBe('/bin/sh')
  })

  it('only the text between the two markers is the PATH', () => {
    expect(pathBetweenMarkers(`noise ${PATH_START}/a:/b${PATH_END} more`)).toBe('/a:/b')
    expect(pathBetweenMarkers(`${PATH_START}/a:/b`)).toBeNull() // cut off
    expect(pathBetweenMarkers('/a:/b')).toBeNull()
    expect(pathBetweenMarkers(`${PATH_START}${PATH_END}`)).toBeNull()
  })

  it('a real interactive login sh prints its PATH between the markers', async () => {
    const login = loginPath({ base: { SHELL: '/bin/sh', HOME: dir, PATH: '/usr/bin:/bin' } })
    expect(await login.path()).toContain('/usr/bin')
  })

  it('concurrent probes of one binary share one version print', async () => {
    const file = tool(join(dir, 'bin'), 'claude')
    const { runs, run } = recorder({ [file]: { code: 0, stdout: '2.0.14\n' } })
    const list = createAllowList({
      names: ['claude'],
      login: { path: () => Promise.resolve(join(dir, 'bin')) },
      run,
    })
    const all = await Promise.all([
      list.probe('claude'),
      list.probe('claude'),
      list.probe('claude'),
    ])
    expect(all).toEqual(Array(3).fill({ found: true, version: '2.0.14' }))
    expect(runs).toHaveLength(1)
    await list.probe('claude')
    expect(runs).toHaveLength(2) // shared only while in flight
  })

  it('a name is found as an executable file on the PATH, in order; nothing else counts', () => {
    const a = join(dir, 'a')
    const b = join(dir, 'b')
    tool(a, 'claude', 0o644) // not executable
    const real = tool(b, 'claude')
    expect(findOnPath('claude', `relative/bin:${a}:${b}`)).toBe(real)
    mkdirSync(join(dir, 'c', 'claude'), { recursive: true }) // a folder is not a binary
    expect(findOnPath('claude', join(dir, 'c'))).toBeNull()
  })

  it('probe runs only `<path> --version` with the login PATH and reads the version', async () => {
    const file = tool(join(dir, 'bin'), 'claude')
    const { runs, run } = recorder({ [file]: { code: 0, stdout: '2.0.14 (Claude Code)\n' } })
    const list = createAllowList({
      names: ['claude'],
      login: { path: () => Promise.resolve(join(dir, 'bin')) },
      base: { HOME: '/h', PATH: '/usr/bin', ANTHROPIC_API_KEY: 'sk' },
      run,
    })
    expect(await list.probe('claude')).toEqual({ found: true, version: '2.0.14' })
    expect(runs).toEqual([
      { file, args: ['--version'], env: { HOME: '/h', PATH: join(dir, 'bin') } },
    ])
  })

  it('probe of a name off the list, or one not installed, runs nothing and answers not found', async () => {
    tool(join(dir, 'bin'), 'bash')
    const { runs, run } = recorder({})
    const list = createAllowList({
      names: ['claude'],
      login: { path: () => Promise.resolve(join(dir, 'bin')) },
      run,
    })
    expect(await list.probe('bash')).toEqual({ found: false })
    expect(await list.probe('claude')).toEqual({ found: false })
    expect(await list.resolve('bash')).toBeNull()
    expect(runs).toEqual([])
  })

  it('a version print that fails, or prints no version, is answered as such', async () => {
    const file = tool(join(dir, 'bin'), 'claude')
    const login = { path: () => Promise.resolve(join(dir, 'bin')) }
    const failing = createAllowList({
      names: ['claude'],
      login,
      run: () => Promise.resolve({ code: null, stdout: '' }),
    })
    expect(await failing.probe('claude')).toEqual({ found: false })
    const quiet = createAllowList({
      names: ['claude'],
      login,
      run: () => Promise.resolve({ code: 0, stdout: 'Claude Code' }),
    })
    expect(await quiet.probe('claude')).toEqual({ found: true })
    expect(await quiet.resolve('claude')).toBe(file)
    expect(versionOf('v1.2.3-beta.4 build')).toBe('1.2.3-beta.4')
  })
})

describe('a plan naming another binary spawns nothing', () => {
  let t: BridgeUnderTest
  afterEach(() => t.remove())

  it('a plan naming a binary off the allow-list is refused not-allowed; nothing spawns', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor({ binary: 'bash' }) } })
    await t.bridge.account('acct-dana')
    expect(await t.bridge.spawn(GRANT, { cols: 80, rows: 24 })).toEqual({
      ok: false,
      refused: 'not-allowed',
    })
    expect(t.ptys).toEqual([])
    expect(t.folders.sweep(new Set())).toBe(0) // no folder was made
  })

  it('an allowed binary that is not installed is refused the same way', async () => {
    t = bridgeUnderTest({ plans: { [GRANT]: planFor() }, installed: { claude: null } })
    await t.bridge.account('acct-dana')
    expect(await t.bridge.spawn(GRANT, { cols: 80, rows: 24 })).toEqual({
      ok: false,
      refused: 'not-allowed',
    })
    expect(t.ptys).toEqual([])
  })
})
