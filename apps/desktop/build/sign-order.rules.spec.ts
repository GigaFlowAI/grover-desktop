import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FLAVOURS } from './flavour.cjs'
import {
  APP_INSTALLER,
  ENTITLEMENTS,
  PART_DIR,
  checkVerdict,
  codeIn,
  codesignArgs,
  developerIdHash,
  developerIdRequirement,
  entitlementsFor,
  gatekeeperNotarized,
  gatekeeperOff,
  notaryArgs,
  notaryOutcome,
  parseArgs,
  pinInstaller,
  signPlan,
  signingConfig,
  teamIn,
  teamRequirement,
} from '../scripts/sign-release.cjs'

// the Developer ID release. Signing,
// notarization and the workflow run only on a Mac with the credentials (the release workflow's
// `sign` job); these check scripts/sign-release.cjs's pure parts and the workflow's shape.
const { release } = FLAVOURS
const TEAM = 'ABCDE12345'
const SCRIPT = readFileSync(join(__dirname, '..', 'scripts', 'sign-release.cjs'), 'utf8')

/** The release workflow: in the export's root templates here, at .github/ in the public tree. */
const WORKFLOW = (() => {
  const candidates = [
    join(__dirname, '..', '..', '..', 'oss', 'root', '.github', 'workflows', 'release.yml'),
    join(__dirname, '..', '..', '..', '.github', 'workflows', 'release.yml'),
  ]
  const found = candidates.find((p) => existsSync(p))
  if (!found) throw new Error('release.yml not found')
  return readFileSync(found, 'utf8')
})()

/** One job's lines of the workflow, by its name (two-space indent under `jobs:`). */
function job(name: string): string {
  const lines = WORKFLOW.split('\n')
  const start = lines.indexOf(`  ${name}:`)
  if (start < 0) throw new Error(`no job ${name}`)
  const end = lines.findIndex((l, i) => i > start && /^ {2}[a-z-]+:$/.test(l))
  return lines.slice(start, end < 0 ? undefined : end).join('\n')
}

const PART = PART_DIR
/** node-pty in the release app (Resources/app), both darwin prebuilds. */
const PTY = 'Contents/Resources/app/node_modules/node-pty/prebuilds'
const PTY_CODE = ['arm64', 'x64'].flatMap((a) => [
  `${PTY}/darwin-${a}/pty.node`,
  `${PTY}/darwin-${a}/spawn-helper`,
])
const APP_CODE = [
  { rel: '', kind: 'bundle' },
  { rel: 'Contents/MacOS/Grover', kind: 'macho' },
  { rel: 'Contents/Resources/listener-check.node', kind: 'macho' },
  { rel: 'Contents/Frameworks/Electron Framework.framework', kind: 'bundle' },
  {
    rel: 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework',
    kind: 'macho',
  },
  {
    rel: 'Contents/Frameworks/Electron Framework.framework/Versions/A/Helpers/chrome_crashpad_handler',
    kind: 'macho',
  },
  {
    rel: 'Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libEGL.dylib',
    kind: 'macho',
  },
  { rel: 'Contents/Frameworks/Electron Helper (Renderer).app', kind: 'bundle' },
  {
    rel: 'Contents/Frameworks/Electron Helper (Renderer).app/Contents/MacOS/Electron Helper (Renderer)',
    kind: 'macho',
  },
  { rel: 'Contents/Frameworks/Squirrel.framework', kind: 'bundle' },
  { rel: 'Contents/Frameworks/Squirrel.framework/Versions/A/Resources/ShipIt', kind: 'macho' },
  { rel: PART, kind: 'bundle' },
  { rel: `${PART}/Contents/MacOS/Grover`, kind: 'macho' },
  { rel: `${PART}/Contents/MacOS/node`, kind: 'macho' },
  ...PTY_CODE.map((rel) => ({ rel, kind: 'macho' as const })),
] as const

describe('signed inside out, each piece with its own entitlements', () => {
  const plan = signPlan(APP_CODE.map((e) => ({ ...e })))
  const at = (rel: string) => plan.findIndex((s: { rel: string }) => s.rel === rel)

  it('every piece of code is signed once, the app last', () => {
    expect(plan).toHaveLength(APP_CODE.length)
    expect(new Set(plan.map((s: { rel: string }) => s.rel)).size).toBe(APP_CODE.length)
    expect(plan[plan.length - 1]).toEqual({ rel: '', entitlements: ENTITLEMENTS.browser })
  })

  it('anything inside a bundle is signed before the bundle', () => {
    for (const outer of APP_CODE.filter((e) => e.kind === 'bundle' && e.rel !== ''))
      for (const inner of APP_CODE.filter((e) => e.rel.startsWith(`${outer.rel}/`)))
        expect(at(inner.rel)).toBeLessThan(at(outer.rel))
  })

  it('the part: node, the launcher, then the part, before the app seals it', () => {
    expect(at(`${PART}/Contents/MacOS/node`)).toBeLessThan(at(PART))
    expect(at(`${PART}/Contents/MacOS/Grover`)).toBeLessThan(at(PART))
    expect(at(PART)).toBeLessThan(at(''))
    expect(at('Contents/Resources/listener-check.node')).toBeLessThan(at(''))
  })

  it('the part keeps its own entitlements; helpers get JIT only, the app JIT and Apple Events; nothing else any', () => {
    expect(entitlementsFor(`${PART}/Contents/MacOS/node`)).toBe(ENTITLEMENTS.node)
    expect(entitlementsFor(`${PART}/Contents/MacOS/Grover`)).toBe(ENTITLEMENTS.launcher)
    expect(entitlementsFor(PART)).toBe(ENTITLEMENTS.launcher)
    expect(entitlementsFor('Contents/Frameworks/Electron Helper (Renderer).app')).toBe(
      ENTITLEMENTS.helpers,
    )
    expect(entitlementsFor('')).toBe(ENTITLEMENTS.browser)
    for (const rel of [
      'Contents/Resources/listener-check.node',
      'Contents/Frameworks/Electron Framework.framework',
      'Contents/Frameworks/Squirrel.framework/Versions/A/Resources/ShipIt',
    ])
      expect(entitlementsFor(rel)).toBeNull()
    // The entitlement files exist and the browser part's never turns off library validation.
    for (const f of Object.values<string>(ENTITLEMENTS))
      expect(existsSync(join(__dirname, f))).toBe(true)
    const browser = readFileSync(join(__dirname, ENTITLEMENTS.browser), 'utf8')
    expect(browser).toContain('com.apple.security.cs.allow-jit')
    expect(browser).not.toMatch(/disable-library-validation|allow-dyld-environment-variables/)
    expect(browser).toContain('com.apple.security.automation.apple-events')
    // Renderers of remote pages never get the app's Apple Events.
    const helpers = readFileSync(join(__dirname, ENTITLEMENTS.helpers), 'utf8').replace(
      /<!--[\s\S]*?-->/g,
      '',
    )
    expect(helpers).toContain('com.apple.security.cs.allow-jit')
    expect(helpers).not.toMatch(
      /apple-events|addressbook|disable-library-validation|allow-dyld-environment-variables/,
    )
  })

  it('node-pty’s module and spawn-helper are signed before the app, with no entitlements, hardened', () => {
    for (const rel of PTY_CODE) {
      expect(at(rel)).toBeGreaterThan(-1)
      expect(at(rel)).toBeLessThan(at(''))
      expect(entitlementsFor(rel)).toBeNull()
      const args = codesignArgs({ rel, entitlements: null }, '/w/Grover.app', {
        identity: 'F'.repeat(40),
        keychain: null,
      })
      expect(args.slice(0, 4)).toEqual(['--force', '--options', 'runtime', '--timestamp'])
      expect(args).not.toContain('--entitlements')
      expect(args[args.length - 1]).toBe(join('/w/Grover.app', rel))
    }
  })

  it('every codesign call has the hardened runtime and a secure timestamp, by hash', () => {
    const cfg = { identity: 'F'.repeat(40), team: TEAM, keychain: '/tmp/k.keychain-db' }
    const args = codesignArgs(
      { rel: PART, entitlements: ENTITLEMENTS.launcher },
      '/w/Grover.app',
      cfg,
    )
    expect(args.slice(0, 4)).toEqual(['--force', '--options', 'runtime', '--timestamp'])
    expect(args).toContain('--entitlements')
    expect(args.join(' ')).toContain(join('build', ENTITLEMENTS.launcher))
    expect(args.slice(-5, -1)).toEqual([
      '--keychain',
      '/tmp/k.keychain-db',
      '--sign',
      'F'.repeat(40),
    ])
    expect(args[args.length - 1]).toBe(join('/w/Grover.app', PART))
    expect(args).not.toContain('--timestamp=none')
    expect(args).not.toContain('--deep')
    const app = codesignArgs({ rel: '', entitlements: null }, '/w/Grover.app', {
      ...cfg,
      keychain: null,
    })
    expect(app).not.toContain('--keychain')
    expect(app[app.length - 1]).toBe('/w/Grover.app')
  })

  it('the team goes into the texts part before anything is signed, and any local pin goes', () => {
    const at2 = (s: string) => SCRIPT.indexOf(s)
    expect(at2("'GroverTeamID', '-string', cfg.team")).toBeGreaterThan(-1)
    expect(at2("'-remove', 'GroverCertHash'")).toBeGreaterThan(-1)
    expect(at2("'GroverTeamID', '-string', cfg.team")).toBeLessThan(at2('signPlan(codeIn(app))'))
  })
})

describe('the identity, the team and the checks', () => {
  it('the team’s Developer ID Application identity, by hash, never another kind or team', () => {
    const listing = [
      '  1) 1111111111111111111111111111111111111111 "Apple Development: Someone (ZZZZZ99999)"',
      `  2) 2222222222222222222222222222222222222222 "Developer ID Installer: Gigaflow (${TEAM})"`,
      '  3) 3333333333333333333333333333333333333333 "Developer ID Application: Other (QQQQQ11111)"',
      `  4) 4444444444444444444444444444444444444444 "Developer ID Application: Gigaflow, Inc. (${TEAM})"`,
      '     4 valid identities found',
    ].join('\n')
    expect(developerIdHash(listing, TEAM)).toBe('4'.repeat(40))
    expect(developerIdHash(listing, 'NOPE000000')).toBeNull()
  })

  it('the requirement both sides check is Apple’s anchor, the bundle id and the team', () => {
    expect(teamRequirement(release.bundleId, TEAM)).toBe(
      `anchor apple generic and identifier "${release.bundleId}" and certificate leaf[subject.OU] = "${TEAM}"`,
    )
    // The texts part (Swift) and the app's listener check build the same clauses.
    const swift = readFileSync(
      join(__dirname, '..', 'native', 'messages', 'Sources', 'MessagesKit', 'Control.swift'),
      'utf8',
    )
    expect(swift).toContain(
      '#"anchor apple generic and identifier "\\#(releaseApp)" and certificate leaf[subject.OU] = "\\#(team)""#',
    )
    // The build's own check also wants Apple's Developer ID markers on the leaf.
    expect(developerIdRequirement(release.bundleId, TEAM)).toContain(
      'certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
    )
  })

  it('the team is read from codesign -dv; ad hoc or self-signed has none', () => {
    expect(teamIn(`Identifier=ai.trygrover.desktop\nTeamIdentifier=${TEAM}\n`)).toBe(TEAM)
    expect(teamIn('Identifier=ai.trygrover.desktop\nTeamIdentifier=not set\n')).toBeNull()
    expect(teamIn('')).toBeNull()
  })

  it('notarytool with the API key, waiting for Apple; only "Accepted" passes', () => {
    const args = notaryArgs('/w/n.zip', { key: '/k.p8', keyId: 'KID', issuer: 'ISS' })
    expect(args.slice(0, 3)).toEqual(['notarytool', 'submit', '/w/n.zip'])
    for (const [flag, v] of [
      ['--key', '/k.p8'],
      ['--key-id', 'KID'],
      ['--issuer', 'ISS'],
      ['--output-format', 'json'],
    ] as const)
      expect(args[args.indexOf(flag) + 1]).toBe(v)
    expect(args).toContain('--wait')
    expect(notaryOutcome('{"id":"abc","status":"Accepted"}')).toEqual({
      id: 'abc',
      accepted: true,
      status: 'Accepted',
    })
    expect(notaryOutcome('{"id":"abc","status":"Invalid"}').accepted).toBe(false)
    expect(notaryOutcome('not json').accepted).toBe(false)
  })

  it('stapled, then Gatekeeper must call it notarized Developer ID', () => {
    expect(
      gatekeeperNotarized(
        '/w/Grover.app: accepted\nsource=Notarized Developer ID\norigin=Developer ID Application: G (ABCDE12345)',
      ),
    ).toBe(true)
    expect(gatekeeperNotarized('/w/Grover.app: accepted\nsource=Developer ID\n')).toBe(false)
    expect(gatekeeperNotarized('/w/Grover.app: rejected\nsource=Unnotarized Developer ID\n')).toBe(
      false,
    )
    const at = (s: string) => SCRIPT.indexOf(s)
    expect(at("'stapler', 'staple'")).toBeGreaterThan(at('notaryArgs(upload'))
    expect(at("'spctl', ['-a', '-vv'")).toBeGreaterThan(at("'stapler', 'staple'"))
  })
})

describe('Gatekeeper’s verdict on the runner', () => {
  const NOTARIZED = '/w/Grover.app: accepted\nsource=Notarized Developer ID\n'

  it('notarized passes; accepted for another reason, or rejected, fails', () => {
    expect(() => checkVerdict(NOTARIZED, 'app')).not.toThrow()
    for (const bad of [
      '/w/Grover.app: accepted\nsource=Developer ID\n',
      '/w/Grover.app: rejected\nsource=Unnotarized Developer ID\n',
      '',
    ])
      expect(() => checkVerdict(bad, 'app')).toThrow(/does not see a notarized/)
  })

  it('Gatekeeper switched off proves nothing either way: said, and the stapled ticket stands', () => {
    const off = '/w/Grover.app: accepted\noverride=security disabled\n'
    expect(gatekeeperOff(off)).toBe(true)
    expect(gatekeeperOff(NOTARIZED)).toBe(false)
    const said: string[] = []
    checkVerdict(off, 'app', (l) => said.push(l))
    expect(said.join()).toContain('Gatekeeper is off')
    // The ticket is checked before the verdict is asked, for the app and for the disk image.
    const at = (s: string) => SCRIPT.indexOf(s)
    expect(at("'validate', app]")).toBeLessThan(at("'exec', app]), 'app')"))
    expect(at("'validate', dmg]")).toBeLessThan(at("gatekeeperDmgArgs(dmg)), 'disk image')"))
  })
})

describe('the installer is pinned to the team that signs, by the sign job', () => {
  const SHIPPED = readFileSync(join(__dirname, '..', 'scripts', 'install.sh'), 'utf8')
  const OURS = 'RTDHKQA2SS'
  const INSTALL = SHIPPED.replace(`TEAM_PIN="${OURS}"`, 'TEAM_PIN=""')

  it('the source names Grover’s own team, so a release under any other stops at signing', () => {
    expect(SHIPPED).toMatch(new RegExp(`^TEAM_PIN="${OURS}"$`, 'm'))
    expect(pinInstaller(SHIPPED, OURS)).toBe(SHIPPED)
    expect(() => pinInstaller(SHIPPED, TEAM)).toThrow(/another team/)
  })

  it('the workflow stops before it builds when the installer would refuse what it publishes', () => {
    const build = job('build')
    const step =
      /- name: The installer takes what this release will be[\s\S]*?run: \|\n([\s\S]*?)\n {6}- /.exec(
        build,
      )
    expect(build.indexOf('The installer takes what')).toBeLessThan(build.indexOf('release-app.cjs'))
    const dir = mkdtempSync(join(tmpdir(), 'grover-pin-'))
    const run = (installer: string, team: string) => {
      writeFileSync(join(dir, 'install.sh'), installer)
      return spawnSync('bash', ['-ec', step?.[1] ?? 'exit 99'], {
        cwd: dir,
        env: { PATH: process.env['PATH'], TEAM: team },
        encoding: 'utf8',
      })
    }
    try {
      expect(run(SHIPPED, OURS).status).toBe(0)
      expect(run(INSTALL, '').status).toBe(0)
      expect(run(SHIPPED, '').status).toBe(1)
      expect(run(SHIPPED, '').stderr).toContain('APPLE_TEAM_ID is not set')
      expect(run(SHIPPED, TEAM).status).toBe(1)
    } finally {
      rmSync(dir, { recursive: true })
    }
  })

  it('the real install.sh, pinned, takes only that team and no unsigned build', () => {
    const pinned = pinInstaller(INSTALL, TEAM)
    expect(pinned.replace(`TEAM_PIN="${TEAM}"`, 'TEAM_PIN=""')).toBe(INSTALL)
    const problem = (kind: string) =>
      spawnSync('sh', ['-c', `${pinned}\npin_problem "${kind}"`], {
        env: { PATH: process.env['PATH'], HOME: '/h', GROVER_INSTALL_LIB: '1' },
        encoding: 'utf8',
      }).stdout
    expect(problem(`signed:${TEAM}`)).toBe('')
    expect(problem('signed:ZZZZZ99999')).toContain('nothing was installed')
    expect(problem('local')).toContain("isn't signed by Apple")
  })

  it('pinned again it is the same; another team, a missing line or two of them stop the release', () => {
    const pinned = pinInstaller(INSTALL, TEAM)
    expect(pinInstaller(pinned, TEAM)).toBe(pinned)
    expect(() => pinInstaller(pinned, 'ZZZZZ99999')).toThrow(/another team/)
    expect(() => pinInstaller('echo', TEAM)).toThrow(/0 TEAM_PIN/)
    expect(() => pinInstaller(`${INSTALL}\nTEAM_PIN=""\n`, TEAM)).toThrow(/2 TEAM_PIN/)
    expect(() => pinInstaller(INSTALL, 'short')).toThrow(/Team ID/)
  })

  it('the copy in the app is pinned before anything is signed, where the build puts it; the published one is checked', () => {
    const at = (s: string) => SCRIPT.indexOf(s)
    expect(at('pinInstaller(fs.readFileSync(inner')).toBeGreaterThan(-1)
    expect(at('pinInstaller(fs.readFileSync(inner')).toBeLessThan(at('signPlan(codeIn(app))'))
    expect(APP_INSTALLER).toBe('Contents/Resources/update/install.sh')
    expect(job('sign')).not.toContain('cp install.sh')
    expect(job('sign')).toContain('grep -qx "TEAM_PIN=\\"$GROVER_TEAM_ID\\"" signed/install.sh')
    expect(job('publish')).toContain('grep -qx "TEAM_PIN=\\"$TEAM\\"" release/install.sh')
  })
})

describe('credentials arrive only from the environment', () => {
  it('missing names are listed; a team must be 10 characters; a name must be Developer ID', () => {
    expect(signingConfig({}, true).problem).toBe(
      'missing GROVER_SIGN_IDENTITY (or GROVER_KEYCHAIN), GROVER_TEAM_ID, GROVER_NOTARY_KEY, GROVER_NOTARY_KEY_ID, GROVER_NOTARY_ISSUER',
    )
    expect(
      signingConfig({ GROVER_KEYCHAIN: '/k', GROVER_TEAM_ID: 'short' }, false).problem,
    ).toMatch(/10-character/)
    expect(
      signingConfig(
        { GROVER_SIGN_IDENTITY: 'Apple Development: X (ABCDE12345)', GROVER_TEAM_ID: TEAM },
        false,
      ).problem,
    ).toMatch(/Developer ID Application/)
    expect(signingConfig({ GROVER_KEYCHAIN: '/k', GROVER_TEAM_ID: TEAM }, false)).toEqual({
      identity: null,
      team: TEAM,
      keychain: '/k',
      feed: null,
      notary: null,
    })
  })

  it('the script and the workflow hold no credential, only names', () => {
    for (const text of [SCRIPT, WORKFLOW]) {
      expect(text).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/)
      expect(text).not.toMatch(/MII[A-Za-z0-9+/]{40,}/)
    }
    for (const name of [
      'MACOS_SIGNING_CERT_P12_BASE64',
      'MACOS_SIGNING_CERT_PASSWORD',
      'APP_STORE_CONNECT_API_KEY_P8',
      'APP_STORE_CONNECT_KEY_ID',
      'APP_STORE_CONNECT_ISSUER_ID',
    ])
      expect(WORKFLOW).toContain(`secrets.${name}`)
  })

  it('--zip and --out are required; --no-notarize is the only switch', () => {
    expect(() => parseArgs([])).toThrow(/--zip/)
    expect(() => parseArgs(['--zip', 'a.zip'])).toThrow(/--out/)
    expect(() => parseArgs(['--bogus'])).toThrow(/unknown option/)
    const o = parseArgs(['--zip', '/r/Grover-mac.zip', '--out', '/s', '--no-notarize'])
    expect(o).toMatchObject({ zip: '/r/Grover-mac.zip', out: '/s', notarize: false })
  })
})

describe('the release workflow', () => {
  it('only a tag (or a hand rerun of one) starts it, never a pull request', () => {
    expect(WORKFLOW).toMatch(
      /^on:\n {2}push:\n {4}tags: \['v\*\.\*\.\*'\]\n {2}workflow_dispatch:/m,
    )
    expect(WORKFLOW).not.toMatch(/pull_request/)
  })

  it('the sign job: a macOS runner, the protected release environment, only when APPLE_TEAM_ID is set', () => {
    const sign = job('sign')
    expect(sign).toMatch(/runs-on: macos-\d+/)
    expect(sign).toContain('environment: release')
    expect(sign).toContain("if: ${{ vars.APPLE_TEAM_ID != '' }}")
    expect(sign).toContain('needs: build')
    expect(sign).toContain(
      'node apps/desktop/scripts/sign-release.cjs --zip release/Grover-mac.zip --out signed',
    )
  })

  it('no dependency code runs where the certificate is; the build job holds no secret', () => {
    const sign = job('sign')
    expect(sign).not.toMatch(/pnpm|npm (?:ci|install)|yarn/)
    expect(job('build')).not.toContain('secrets.')
    expect(job('publish')).not.toContain('secrets.')
    // The keychain and the key are this run's only, and forgotten whatever happens.
    expect(sign).toContain('security delete-keychain')
    expect(sign).toMatch(/if: \$\{\{ always\(\) \}\}/)
    // Apple's intermediate is checked by its hash before it is trusted.
    expect(sign).toMatch(
      /[0-9a-f]{64} {2}\$RUNNER_TEMP\/DeveloperIDG2CA\.cer" \| shasum -a 256 -c -/,
    )
  })

  it('once signing is configured, an unsigned build is never published', () => {
    const publish = job('publish')
    expect(publish).toContain('needs: [build, sign]')
    // Runs when sign is skipped (not configured), never when it failed or was cancelled.
    expect(publish).toContain('!cancelled()')
    expect(publish).toContain("needs.build.result == 'success'")
    expect(publish).toContain(
      "(needs.sign.result == 'success' || (vars.APPLE_TEAM_ID == '' && needs.sign.result == 'skipped'))",
    )
    expect(publish).toContain('name: release-signed')
    expect(publish).toContain('signed-by-team.txt')
    expect(publish).toContain('not publishing it')
    // The marker is the sign job's and is not published.
    expect(job('sign')).toContain('> signed/signed-by-team.txt')
    expect(publish).toContain('rm release/signed-by-team.txt')
  })

  it('every missing signing secret is named before anything is signed', () => {
    const sign = job('sign')
    expect(sign.indexOf('Every signing secret is set')).toBeLessThan(
      sign.indexOf('node apps/desktop/scripts/sign-release.cjs'),
    )
    expect(sign).toContain('the release environment lacks')
  })
})

describe('what is code in the app', () => {
  it('bundles and Mach-O files (thin or fat), never through a symlink', () => {
    const app = mkdtempSync(join(tmpdir(), 'sign-code-'))
    try {
      const fw = join(app, 'Contents', 'Frameworks', 'X.framework')
      mkdirSync(join(fw, 'Versions', 'A'), { recursive: true })
      writeFileSync(join(fw, 'Versions', 'A', 'X'), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 1]))
      symlinkSync('A', join(fw, 'Versions', 'Current'))
      symlinkSync('Versions/Current/X', join(fw, 'X'))
      mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true })
      writeFileSync(join(app, 'Contents', 'MacOS', 'Fat'), Buffer.from([0xca, 0xfe, 0xba, 0xbf, 0]))
      writeFileSync(join(app, 'Contents', 'MacOS', 'script.js'), 'x')
      mkdirSync(join(app, 'Contents', 'PlugIns', 'P.appex'), { recursive: true })
      // node-pty's spawn-helper (no extension, and shipped without its exec bit) and module.
      const pty = join(app, ...PTY.split('/'), 'darwin-arm64')
      mkdirSync(pty, { recursive: true })
      writeFileSync(join(pty, 'spawn-helper'), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 2]), {
        mode: 0o644,
      })
      writeFileSync(join(pty, 'pty.node'), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 3]))
      writeFileSync(join(pty, '..', '..', 'package.json'), '{}')
      const rels = codeIn(app).map((e) => `${e.kind} ${e.rel}`)
      expect(rels.sort()).toEqual(
        [
          'bundle ',
          `macho ${PTY}/darwin-arm64/pty.node`,
          `macho ${PTY}/darwin-arm64/spawn-helper`,
          'bundle Contents/Frameworks/X.framework',
          'bundle Contents/PlugIns/P.appex',
          'macho Contents/Frameworks/X.framework/Versions/A/X',
          'macho Contents/MacOS/Fat',
        ].sort(),
      )
    } finally {
      rmSync(app, { recursive: true, force: true })
    }
  })
})
