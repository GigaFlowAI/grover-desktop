import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createUpdateRun, type UpdateRun } from '../src/main/updates/update-run'
import { fakeMac, type FakeMac } from '../test/updates/fake-mac'

// the real update.sh and install.sh, run by the
// app's own runner on a pretend Mac (test/updates/fake-mac.ts).
const TEAM = 'ABCDE12345'
const SCRIPT = readFileSync(join(__dirname, '..', 'scripts', 'update.sh'), 'utf8')

// The scripts wait in whole seconds, as they do on a Mac.
jest.setTimeout(40_000)

let mac: FakeMac
let run: UpdateRun
let running: ChildProcess | null = null
beforeEach(() => {
  mac = fakeMac()
  mac.install({ version: '1.0.0' })
  mac.publish({ version: '1.1.0' })
  run = createUpdateRun({
    scripts: mac.scripts,
    dir: mac.applications,
    state: mac.state,
    env: mac.env,
  })
})
afterEach(() => {
  running?.kill('SIGKILL')
  running = null
  mac.close()
})

/** Stands in for the running Grover: the swap waits for this process to end. */
const grover = (): number => {
  running = spawn('sleep', ['30'], { stdio: 'ignore' })
  return running.pid ?? 0
}
const quit = (): void => void running?.kill('SIGKILL')
const stage = (version = '1.1.0') => run.stage(version, () => undefined)
const until = async (ok: () => boolean, ms = 15_000): Promise<void> => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end;)
    await new Promise((r) => setTimeout(r, 50))
  expect(ok()).toBe(true)
}
/** The whole swap: Grover quits when the script says it waits; resolves when the script is done. */
async function swap(version = '1.1.0'): Promise<void> {
  const s = run.swap(version, grover())
  expect(await s.waiting).toBe(true)
  quit()
  await s.ended
}

describe('getting the update ready changes nothing but the staged copy', () => {
  it('downloads, checks, signs and stages the release while Grover runs', async () => {
    const steps: string[] = []
    expect(await run.stage('1.1.0', (s) => steps.push(s))).toEqual({ ok: true, newSigner: false })
    expect(steps).toEqual(
      expect.arrayContaining(['download', 'checksum', 'contents', 'signing', 'copy']),
    )
    expect(mac.installed()).toBe('1.0.0')
    expect(mac.files()).toEqual(['.Grover.app.installing', 'Grover.app'])
    // Its folder of downloads and its lock are gone.
    expect(readdirSync(join(mac.root, 'tmp'))).toEqual([])
    expect(existsSync(join(mac.state, 'lock'))).toBe(false)
  })

  it.each([
    ['the download does not arrive', 'download', () => offline()],
    ['it is not what the checksum says', 'checksum', () => badChecksum()],
    ['it holds another version', 'contents', () => mac.publish({ version: '1.2.0' })],
    ['it is another app', 'contents', () => mac.publish({ version: '1.1.0', bundleId: 'x.y' })],
    [
      'it does not verify once signed',
      'signing',
      () => mac.publish({ version: '1.1.0', marks: ['broken'] }),
    ],
    [
      'the password prompt was closed',
      'signing',
      () => (mac.unmark('identity'), mac.mark('password-cancelled')),
    ],
    ['no room for the copy', 'copy', () => mac.mark('disk-full')],
  ])('%s: fails at %s, and Grover stays as it is', async (_what, why, arrange) => {
    arrange()
    expect(await stage()).toEqual({ ok: false, why })
    expect(mac.installed()).toBe('1.0.0')
    expect(mac.files()).toEqual(['Grover.app'])
    expect(mac.log().filter((l) => l.startsWith('open'))).toEqual([])
  })
  const offline = (): void => {
    run = createUpdateRun({
      scripts: mac.scripts,
      dir: mac.applications,
      state: mac.state,
      env: { ...mac.env, GROVER_INSTALL_BASE: `file://${mac.root}/nowhere` },
    })
  }
  const badChecksum = (): void =>
    writeFileSync(join(mac.release, 'Grover-mac.zip.sha256'), `${'0'.repeat(64)}  Grover-mac.zip\n`)

  it('one at a time; a lock whose owner is gone is taken over', async () => {
    mac.mark('held-ditto') // the first can't finish, and free the lock, before the second asks
    const first = stage()
    await until(() => existsSync(join(mac.state, 'lock', 'pid')))
    expect(await stage()).toEqual({ ok: false, why: 'busy' })
    mac.unmark('held-ditto')
    expect(await first).toMatchObject({ ok: true })
    const gone = spawnSync('true').pid
    spawnSync('mkdir', [join(mac.state, 'lock')])
    writeFileSync(join(mac.state, 'lock', 'pid'), `${gone}\n`)
    expect(await stage()).toMatchObject({ ok: true })
    // A number another program has now, and an update that has only just begun.
    spawnSync('mkdir', [join(mac.state, 'lock')])
    writeFileSync(join(mac.state, 'lock', 'pid'), `${process.pid}\n`)
    expect(await stage()).toMatchObject({ ok: true })
    spawnSync('mkdir', [join(mac.state, 'lock')])
    expect(await stage()).toEqual({ ok: false, why: 'busy' })
  })

  it('a download is stopped with everything it started, and leaves no lock', async () => {
    mac.mark('held-ditto') // it can't finish before it is stopped
    const going = stage()
    // Once ditto itself runs: sh can lose a signal that comes just as it starts a command.
    await until(() => mac.log().includes('ditto held'))
    expect(existsSync(join(mac.state, 'lock'))).toBe(true)
    run.stop()
    expect(await going).toMatchObject({ ok: false })
    expect(existsSync(join(mac.state, 'lock'))).toBe(false)
    expect(mac.files()).toEqual(['Grover.app'])
  })

  it('never a downgrade, even if the app asked for one', async () => {
    mac.install({ version: '1.10.0' })
    expect(await stage()).toEqual({ ok: false, why: 'contents' })
    mac.install({ version: '1.1.0' })
    expect(await stage()).toEqual({ ok: false, why: 'contents' })
    expect(mac.files()).toEqual(['Grover.app'])
  })

  it('an Apple-signed Grover is never replaced by a release Apple did not sign', async () => {
    mac.install({ version: '1.0.0', team: TEAM })
    expect(await stage()).toEqual({ ok: false, why: 'signer' })
    mac.publish({ version: '1.1.0', team: 'ZZZZZ99999' })
    expect(await stage()).toEqual({ ok: false, why: 'signer' })
    expect(mac.installed()).toBe('1.0.0')
  })

  it('the first Apple-signed release says macOS will ask for its permissions again', async () => {
    mac.publish({ version: '1.1.0', team: TEAM })
    expect(await stage()).toEqual({ ok: true, newSigner: true })
  })
})

describe('the swap leaves a working Grover, whatever happens', () => {
  beforeEach(async () => {
    expect(await stage()).toMatchObject({ ok: true })
  })

  it('waits for Grover to quit, installs, opens it, and clears up once it says it opened', async () => {
    const s = run.swap('1.1.0', grover())
    expect(await s.waiting).toBe(true)
    await new Promise((r) => setTimeout(r, 300))
    expect(mac.installed()).toBe('1.0.0')
    quit()
    await s.ended
    expect(mac.installed()).toBe('1.1.0')
    expect(mac.files()).toEqual(['Grover.app'])
    expect(mac.log()).toContain('open 1.1.0')
    expect(mac.log().filter((l) => l.startsWith('launchctl kickstart'))).toHaveLength(1)
    expect(run.takeFailure()).toBeNull()
  })

  it('slow to say it opened, but running: it counts as opened', async () => {
    mac.publish({ version: '1.1.0', marks: ['silent'] })
    await stage()
    await swap()
    expect(mac.installed()).toBe('1.1.0')
    expect(run.takeFailure()).toBeNull()
  })

  it.each([
    ['the new one closes at once', 'open', ['dies']],
    ['the new one does not verify in place', 'swap', ['broken-in-place']],
  ])(
    '%s: fails at %s; the old one is back, open, and says why once',
    async (_what, why, marks) => {
      mac.publish({ version: '1.1.0', marks })
      expect(await stage()).toMatchObject({ ok: true })
      await swap()
      expect(mac.installed()).toBe('1.0.0')
      expect(mac.files()).toEqual(['Grover.app'])
      expect(mac.log().at(-1)).toBe('open 1.0.0')
      expect(run.takeFailure()).toEqual({ why, version: '1.1.0' })
      expect(run.takeFailure()).toBeNull()
    },
  )

  it('a staged copy that no longer checks out is never swapped in', async () => {
    writeFileSync(join(mac.applications, '.Grover.app.installing', 'Contents', 'broken'), '')
    await swap()
    expect(mac.installed()).toBe('1.0.0')
    expect(mac.files()).toEqual(['Grover.app'])
    expect(mac.log().at(-1)).toBe('open 1.0.0')
    expect(run.takeFailure()).toEqual({ why: 'contents', version: '1.1.0' })
  })

  it('Grover never quits: nothing is replaced', async () => {
    run = createUpdateRun({
      scripts: mac.scripts,
      dir: mac.applications,
      state: mac.state,
      env: { ...mac.env, GROVER_UPDATE_WAIT: '1' },
    })
    const s = run.swap('1.1.0', grover())
    expect(await s.ended).toBe('quit')
    expect(mac.installed()).toBe('1.0.0')
  })

  /** The swap run by itself (Grover has already quit), to be stopped or read from outside. */
  const alone = (shell = 'sh', pid = spawnSync('true').pid) => {
    const child = spawn(
      shell,
      [
        join(mac.scripts, 'update.sh'),
        ...['swap', '--dir', mac.applications, '--version', 'v1.1.0'],
        ...['--state', mac.state, '--pid', String(pid)],
      ],
      { env: mac.env, stdio: ['ignore', 'pipe', 'ignore'] },
    )
    return { child, ended: new Promise((r) => child.on('close', r)) }
  }

  it('stopped during the swap, it puts the old one back and opens it', async () => {
    mac.mark('held-launchctl') // the swap can't go on before it is stopped
    const { child, ended } = alone()
    child.stdout.resume()
    await until(() => mac.log().some((l) => l.startsWith('launchctl')))
    child.kill('SIGTERM')
    mac.unmark('held-launchctl')
    await ended
    expect(mac.installed()).toBe('1.0.0')
    expect(mac.files()).toEqual(['Grover.app'])
    expect(mac.log().at(-1)).toBe('open 1.0.0')
    expect(run.takeFailure()).toEqual({ why: 'swap', version: '1.1.0' })
  })

  it('stopped once the new one is up, it leaves the new one running', async () => {
    mac.publish({ version: '1.1.0', marks: ['silent'] })
    await stage()
    const { child, ended } = alone()
    child.stdout.resume()
    await until(() => mac.log().includes('open 1.1.0'))
    child.kill('SIGTERM')
    await ended
    expect(mac.installed()).toBe('1.1.0')
    expect(mac.files()).toEqual(['Grover.app'])
    expect(run.takeFailure()).toBeNull()
  })

  // macOS's sh is bash 3.2, which carries what it couldn't write into the next $(…).
  it.each(['sh', 'bash'])(
    '%s: nobody reads its words once Grover quit, and every check still holds',
    async (shell) => {
      const { child, ended } = alone(shell)
      child.stdout.destroy()
      await ended
      expect(mac.installed()).toBe('1.1.0')
      expect(readFileSync(join(mac.state, 'result'), 'utf8')).toBe('ok 1.1.0\n')
    },
  )

  it('Grover quit but its number is in use again: the old one is opened, not left closed', async () => {
    const child = spawn(
      'sh',
      [
        join(mac.scripts, 'update.sh'),
        ...['swap', '--dir', mac.applications, '--version', 'v1.1.0'],
        ...['--state', mac.state, '--pid', String(grover())],
      ],
      { env: { ...mac.env, GROVER_UPDATE_WAIT: '1' }, stdio: 'ignore' },
    )
    await new Promise((r) => child.on('close', r))
    expect(mac.installed()).toBe('1.0.0')
    expect(mac.log().at(-1)).toBe('open 1.0.0')
    expect(run.takeFailure()).toEqual({ why: 'quit', version: '1.1.0' })
  })

  it('a run cut off between its two renames is put right by the next', async () => {
    spawnSync('mv', [mac.app, join(mac.applications, '.Grover.app.previous')])
    await swap()
    expect(mac.installed()).toBe('1.1.0')
    expect(mac.files()).toEqual(['Grover.app'])
  })

  it('a broken app in place gives way to the good one kept beside it', async () => {
    const kept = join(mac.applications, '.Grover.app.previous')
    spawnSync('cp', ['-R', mac.app, kept])
    writeFileSync(join(mac.app, 'Contents', 'broken'), '')
    mac.publish({ version: '1.1.0', marks: ['broken-in-place'] })
    await stage()
    await swap()
    expect(mac.installed()).toBe('1.0.0')
    expect(existsSync(join(mac.app, 'Contents', 'broken'))).toBe(false)
    expect(mac.files()).toEqual(['Grover.app'])
  })

  it('the app kept aside still counts as the installed one for every refusal', async () => {
    mac.install({ version: '1.0.0', team: TEAM })
    spawnSync('mv', [mac.app, join(mac.applications, '.Grover.app.previous')])
    await swap()
    expect(mac.installed()).toBe('1.0.0')
    expect(run.takeFailure()).toEqual({ why: 'signer', version: '1.1.0' })
  })
})

describe('the script takes nothing it could be tricked with', () => {
  const direct = (...args: string[]) =>
    spawnSync('sh', [join(mac.scripts, 'update.sh'), ...args], { env: mac.env, encoding: 'utf8' })

  it('a version, a folder and a pid of the right shape, or nothing runs', () => {
    const ok = ['--dir', mac.applications, '--state', mac.state]
    for (const v of ['1.1.0', 'v1.1', 'v1.1.0; id', '$(id)', 'v1.1.0\nv1.1.0', '../x', ''])
      expect(direct('stage', ...ok, '--version', v).status).not.toBe(0)
    expect(
      direct('stage', '--dir', 'here', '--state', mac.state, '--version', 'v1.1.0').status,
    ).not.toBe(0)
    expect(direct('swap', ...ok, '--version', 'v1.1.0', '--pid', '1 2').status).not.toBe(0)
    expect(direct('remove', ...ok, '--version', 'v1.1.0').status).not.toBe(0)
    expect(mac.files()).toEqual(['Grover.app'])
  })

  it('no eval, no sudo, no download of its own: install.sh’s functions do the work', () => {
    const code = SCRIPT.split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n')
    expect(code).not.toMatch(/\beval\b|\bsudo\b|\bcurl\b|\bsh -c\b|osascript/)
    for (const f of [
      'prepare_app',
      'check_dest',
      'swap_in',
      'swap_back',
      'pin_problem',
      'verify_signed',
    ])
      expect(code).toContain(f)
    for (const rm of code.match(/rm -rf[^\n]*/g) ?? [])
      expect(rm).toMatch(/rm -rf "\$\{[A-Za-z_]+:\?\}/)
  })

  it('it speaks from a subshell (bash 3.2 keeps what it could not write), and lists processes byte by byte', () => {
    expect(SCRIPT).toContain(`tell() { (printf '%s\\n' "$*") 2>/dev/null || true; }`)
    const install = readFileSync(join(__dirname, '..', 'scripts', 'install.sh'), 'utf8')
    expect(install).toContain('ps -axo command= | LC_ALL=C tr ')
  })

  it('the downloads are HTTPS only, redirects included, unless a spec names a folder', () => {
    const lib = `GROVER_INSTALL_LIB=1; . "${join(mac.scripts, 'install.sh')}"; curl() { echo "$*"; }; WORK=/w; VERSION=v1.1.0; download_release`
    const out = spawnSync('sh', ['-c', lib], {
      env: { PATH: process.env['PATH'], HOME: '/h' },
      encoding: 'utf8',
    }).stdout
    const curls = out.split('\n').filter((l) => l.startsWith('-fsSL'))
    expect(curls).toHaveLength(2)
    for (const c of curls) {
      expect(c).toContain('--proto =https ')
      expect(c).toContain('https://github.com/GigaFlowAI/grover-desktop/releases/download/v1.1.0/')
    }
  })
})

describe('install.sh keeps the old app until the new one is in', () => {
  const install = () =>
    spawnSync('sh', [join(mac.scripts, 'install.sh'), '--dir', mac.applications], {
      env: mac.env,
      encoding: 'utf8',
    })

  it('installs, and never opens the app', () => {
    expect(install()).toMatchObject({ status: 0 })
    expect(mac.installed()).toBe('1.1.0')
    expect(mac.files()).toEqual(['Grover.app'])
    expect(mac.log().filter((l) => l.startsWith('open'))).toEqual([])
  })

  it('a new app that does not verify in place is taken out again', () => {
    mac.publish({ version: '1.1.0', marks: ['broken-in-place'] })
    const r = install()
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('the old one was put back')
    expect(mac.installed()).toBe('1.0.0')
    expect(mac.files()).toEqual(['Grover.app'])
  })

  it('uninstalling takes what an update left hidden, too', () => {
    for (const n of ['installing', 'previous'])
      spawnSync('cp', ['-R', mac.app, join(mac.applications, `.Grover.app.${n}`)])
    const r = spawnSync(
      'sh',
      [join(mac.scripts, 'install.sh'), '--uninstall', '--dir', mac.applications],
      { env: mac.env, encoding: 'utf8' },
    )
    expect(r.stderr + String(r.status)).toMatch(/0$/)
    expect(mac.files()).toEqual([])
  })

  it('refuses while Grover runs', async () => {
    running = spawn(join(mac.app, 'Contents', 'MacOS', 'Grover'), [], {
      env: mac.env,
      stdio: 'ignore',
    })
    await until(() => existsSync(join(mac.state, 'opened')))
    const r = install()
    expect(r.stderr).toContain('Grover is running. Quit it')
    expect(mac.installed()).toBe('1.0.0')
  })
})
