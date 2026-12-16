import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

// the contract is small and the only seam.
// Of the workspace's packages the desktop depends on and imports only `@grover/device-protocol`,
// and nothing reaches into the server's or the web app's code or another package's files.
// (`@grover/local-imessage` is never a dependency: `build/messages/build.sh` bundles it into the
// Messages part's `core.js` by path.) The contract folder imports only zod, the protocol
// and its siblings.
// LocalHost also uses `@grover/agent-session` (the
// SessionHost@1 contract, its registries and the kit) and `@grover/session-host` (the host core),
// and only from `src/main/session-host/`: nothing else of the desktop imports them.
// `@grover/agent-session/testing` (the kit and the fakes) only from that folder's specs, its
// testing.ts and its test-entry.ts (the bundled test host).
const ROOT = join(__dirname, '..')
const PROTOCOL = '@grover/device-protocol'
const SESSIONS = ['@grover/agent-session', '@grover/session-host'] as const
const TESTING = '@grover/agent-session/testing'
const SESSION_DIR = join('src', 'main', 'session-host') + sep
const testOnly = (f: string): boolean =>
  f.endsWith('.spec.ts') || /(^|[\\/])(testing|test-entry)\.ts$/.test(f)
const sessionImportOk = (i: string, f: string): boolean =>
  f.startsWith(SESSION_DIR) &&
  ((SESSIONS as readonly string[]).includes(i) || (i === TESTING && testOnly(f)))
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8')
const files = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : /\.(ts|tsx|cjs|mjs)$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  )
const importsOf = (src: string): string[] =>
  [
    ...src.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/g),
    ...src.matchAll(/\b(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)/g),
  ].map((m) => m[1] ?? '')

describe('the desktop imports only the protocol and, for sessions, the session packages', () => {
  it('package.json lists no workspace package but the protocol and the session packages', () => {
    const pkg = JSON.parse(read('package.json')) as Record<
      string,
      Record<string, string> | undefined
    >
    const names = [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ].flatMap((k) => Object.keys(pkg[k] ?? {}))
    const workspace = [PROTOCOL, ...SESSIONS].sort()
    expect(names.filter((n) => /^@(grover|vera)\//.test(n)).sort()).toEqual(workspace)
    expect(
      Object.entries(pkg['dependencies'] ?? {})
        .filter(([, v]) => v.startsWith('workspace:'))
        .map(([n]) => n)
        .sort(),
    ).toEqual(workspace)
  })

  it('no file imports another workspace package or app; the session packages only under src/main/session-host', () => {
    const bad = [...files('src'), ...files('test'), ...files('scripts')].flatMap((f) =>
      importsOf(read(f))
        .filter(
          (i) =>
            (/^@(grover|vera)\//.test(i) && i !== PROTOCOL && !sessionImportOk(i, f)) ||
            /(^|\/)(packages|apps|vera)\//.test(i) ||
            (i.startsWith('.') && !resolve(ROOT, dirname(f), i).startsWith(ROOT + sep)),
        )
        .map((i) => `${f}: ${i}`),
    )
    expect(bad).toEqual([])
  })

  it('the mirrored copies are gone: the device frames come from the protocol package', () => {
    const device = read('src/contracts/device.ts')
    expect(device).toContain(`from '${PROTOCOL}'`)
    for (const copied of [
      "z.strictObject({\n  type: z.literal('rpc')",
      'Source: helperFailureSchema',
    ])
      expect(device).not.toContain(copied)
  })
})

describe('the contracts import only zod, the protocol and their siblings', () => {
  const contracts = files('src/contracts').filter((f) => !f.endsWith('.spec.ts'))

  it('bridge, ipc, tabs and device exist', () => {
    for (const n of ['bridge', 'ipc', 'tabs', 'device'])
      expect(contracts).toContain(`src/contracts/${n}.ts`)
  })

  it.each(contracts)(
    '%s imports only zod, @grover/device-protocol and its siblings',
    (f) => {
      expect(
        importsOf(read(f)).filter((i) => i !== 'zod' && i !== PROTOCOL && !/^\.\/[\w-]+$/.test(i)),
      ).toEqual([])
    },
  )
})

describe('the browser part never runs or reads what the Messages part does', () => {
  const src = files('src').filter((f) => !f.endsWith('.spec.ts'))

  it('no file under src/ names a Messages, address book or chat.db path', () => {
    const bad = src.filter((f) =>
      /Library\/Messages|chat\.db|AddressBook|Application Support\/AddressBook/.test(read(f)),
    )
    expect(bad).toEqual([])
  })

  it("nothing on the part's path (capabilities/macos/) starts a process", () => {
    const bad = src
      .filter((f) => f.startsWith(join('src', 'main', 'capabilities', 'macos')))
      .filter((f) => /child_process|utilityProcess|\bspawn\(|\bfork\(/.test(read(f)))
    expect(bad).toEqual([])
  })

  it('@grover/local-imessage is no dependency of the app (a build input by path only)', () => {
    expect(read('package.json')).not.toContain('@grover/local-imessage')
  })
})

describe('the canvas tab’s preload is its own, narrower one', () => {
  it('preload/canvas.ts imports only electron, the canvas contracts and its own rules', () => {
    for (const f of ['src/preload/canvas.ts', 'src/preload/canvas-preload.rules.ts'])
      expect({
        f,
        imports: importsOf(read(f)).filter(
          (i) =>
            ![
              'electron',
              '../contracts/canvas-address',
              '../contracts/canvas-protocol',
              './canvas-preload.rules',
            ].includes(i),
        ),
      }).toEqual({ f, imports: [] })
  })

  it('the canvas tab is built with the canvas preload, never the app’s', () => {
    const electron = read('src/main/canvas/canvas-electron.ts')
    expect(electron).toContain('canvasPreloadPath()')
    expect(electron).not.toMatch(/\bpreloadPath\(\)|MAIN_PARTITION|grover-tabs-me|persist:/)
  })
})
