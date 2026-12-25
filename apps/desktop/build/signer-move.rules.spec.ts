import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { settleSigner } from '../src/main/updates/signer-move'
import { createUpdateRun } from '../src/main/updates/update-run'
import { fakeMac, type FakeMac } from '../test/updates/fake-mac'

// the dmg's Grover dragged over a "Grover Local" install. The
// app's own code runs the real update.sh and install.sh on a pretend Mac (test/updates/fake-mac.ts).
const TEAM = 'ABCDE12345'
const RESET = [
  'tccutil reset All ai.trygrover.desktop',
  'tccutil reset All ai.trygrover.desktop.messages',
]

jest.setTimeout(40_000)

let mac: FakeMac
beforeEach(() => {
  mac = fakeMac()
  mac.mark('part-pairing')
})
afterEach(() => mac.close())

const resources = (): string => join(mac.app, 'Contents', 'Resources')
/** Grover dragged into Applications: the whole bundle is replaced and nothing else runs. */
function drag(team?: string): void {
  mac.install({ version: '1.1.0', ...(team ? { team } : {}) })
  mkdirSync(join(resources(), 'update'), { recursive: true })
  for (const f of ['update.sh', 'install.sh'])
    cpSync(join(mac.scripts, f), join(resources(), 'update', f))
  if (team) writeFileSync(join(resources(), 'update.json'), '{}')
}
const open = (inApplications = true): Promise<boolean> =>
  settleSigner({
    resources: resources(),
    dir: mac.applications,
    state: mac.state,
    inApplications,
    env: mac.env,
  })
const identity = (): boolean => existsSync(join(mac.root, 'identity'))
const resets = (): string[] => mac.log().filter((l) => l.startsWith('tccutil'))

describe('the dmg over a "Grover Local" install', () => {
  it('the first open stops the old part, resets both grants, forgets its pairing and removes the identity', async () => {
    drag(TEAM)
    expect(await open()).toBe(true)
    expect(mac.log()[0]).toMatch(/^launchctl bootout gui\/\d+\/ai\.trygrover\.desktop\.messages$/)
    expect(resets()).toEqual(RESET)
    expect(mac.log()).toContain('forgot ai.trygrover.desktop.messages')
    expect(identity()).toBe(false)
    // The app is where the person put it, and no lock is left.
    expect(mac.installed()).toBe('1.1.0')
    expect(existsSync(join(mac.state, 'lock'))).toBe(false)
  })

  it('once per Mac: a later open never takes back what the person has given since', async () => {
    drag(TEAM)
    await open()
    mac.mark('identity') // it couldn't be removed, or was made again
    expect(await open()).toBe(false)
    expect(resets()).toEqual(RESET)
  })

  it('a Mac that never had "Grover Local": nothing is reset', async () => {
    mac.unmark('identity')
    drag(TEAM)
    expect(await open()).toBe(false)
    expect(mac.log()).toEqual([])
    expect(existsSync(join(mac.state, 'moved'))).toBe(true)
  })

  it.each([
    ['a "Grover Local" app itself', undefined, true],
    ['an Apple-signed app opened from the dmg', TEAM, false],
  ])('%s changes nothing, and leaves the move for later', async (_what, team, inApps) => {
    drag(team)
    expect(await open(inApps)).toBe(false)
    expect(resets()).toEqual([])
    expect(identity()).toBe(true)
    expect(existsSync(join(mac.state, 'moved'))).toBe(false)
  })

  it('the script asks the signature itself, not the file beside it', async () => {
    drag()
    writeFileSync(join(resources(), 'update.json'), '{}')
    expect(await open()).toBe(false)
    expect(resets()).toEqual([])
    expect(identity()).toBe(true)
  })

  it('the update button’s move resets once too: the new app’s first open adds nothing', async () => {
    mac.install({ version: '1.0.0' })
    mac.publish({ version: '1.1.0', team: TEAM })
    const run = createUpdateRun({
      scripts: mac.scripts,
      dir: mac.applications,
      state: mac.state,
      env: mac.env,
    })
    expect(await run.stage('1.1.0', () => undefined)).toEqual({ ok: true, newSigner: true })
    // A pid no process has: Grover has quit.
    const ended = run.swap('1.1.0', 2 ** 22 + 1).ended
    await ended
    expect(mac.installed()).toBe('1.1.0')
    expect(resets()).toEqual(RESET)
    drag(TEAM)
    mac.mark('identity')
    expect(await open()).toBe(false)
    expect(resets()).toEqual(RESET)
  })

  it.each([
    ['Grover’s own team', 'RTDHKQA2SS', { ok: true, newSigner: true }],
    ['another Apple team', TEAM, { ok: false }],
    ['nobody', undefined, { ok: false }],
  ])('the installer as shipped, a release signed by %s', async (_who, team, answer) => {
    mac.close()
    mac = fakeMac('shipped')
    mac.install({ version: '1.0.0' })
    mac.publish({ version: '1.1.0', ...(team ? { team } : {}) })
    const run = createUpdateRun({
      scripts: mac.scripts,
      dir: mac.applications,
      state: mac.state,
      env: mac.env,
    })
    expect(await run.stage('1.1.0', () => undefined)).toMatchObject(answer)
    // Making it ready changes nothing yet; a refused one changes nothing at all.
    expect(mac.installed()).toBe('1.0.0')
    expect(resets()).toEqual([])
  })

  it('the app settles the signer before it starts the texts part', () => {
    const provider = readFileSync(
      join(__dirname, '..', 'src', 'main', 'capabilities', 'macos', 'provider.ts'),
      'utf8',
    )
    const at = provider.indexOf('void settleSigner({')
    expect(at).toBeGreaterThan(-1)
    expect(provider.indexOf('return texts.start()', at)).toBeGreaterThan(at)
    // The only start in createProvider: nothing registers the part before it.
    const create = provider.slice(provider.indexOf('export function createProvider'))
    expect(create.match(/texts\.start\(\)/g)).toHaveLength(1)
  })
})
