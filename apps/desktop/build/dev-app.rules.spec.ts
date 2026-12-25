import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  APP_ICON,
  ELECTRON_ICON,
  appFolder,
  appPackageJson,
  applyEnv,
  buildOf,
  certHashOf,
  devPeerRequirement,
  DEV_FUSES,
  FUSE,
  FUSE_SENTINEL,
  fuseBinary,
  helperBundleId,
  identityHash,
  nextSteps,
  parseArgs,
  parseEnv,
  plistValues,
  readFuses,
  setFuses,
} from '../scripts/dev-app.cjs'
import { defines } from '../scripts/bundle.cjs'
import { APPLE_EVENTS_USAGE, FLAVOURS } from './flavour.cjs'

// `pnpm desktop:dev-app`'s pure parts. The build
// itself (ditto, plutil, codesign) runs only on a Mac; the developer's run is recorded in 017.md.
const { dev, release } = FLAVOURS
const DESKTOP = join(__dirname, '..')

describe('the command line', () => {
  it('no flag builds Grover (Dev) against local dev and installs it', () => {
    expect(parseArgs([])).toEqual({
      flavour: 'dev',
      origin: null,
      writeEnv: false,
      install: true,
      sign: null,
      help: false,
    })
    expect(buildOf(parseArgs([]))).toEqual({ flavour: dev, origin: 'http://app.localhost:3000' })
    expect(parseArgs(['--']).flavour).toBe('dev') // pnpm's separator
  })

  it('--platform builds the release flavour against the Grover platform', () => {
    expect(buildOf(parseArgs(['--platform']))).toEqual({
      flavour: release,
      origin: 'https://app.trygrover.ai',
    })
  })

  it('--origin takes only a local host, and never with --platform', () => {
    expect(buildOf(parseArgs(['--origin', 'http://localhost:3000'])).origin).toBe(
      'http://localhost:3000',
    )
    expect(() => buildOf(parseArgs(['--origin', 'https://app.trygrover.ai']))).toThrow(
      /dev build can't use/,
    )
    expect(() => parseArgs(['--platform', '--origin', 'http://localhost:3000'])).toThrow()
  })

  it('an unknown flag, a bare --sign or --write-env with --platform is refused', () => {
    expect(() => parseArgs(['--prod'])).toThrow(/unknown option --prod/)
    expect(() => parseArgs(['--sign'])).toThrow(/needs an identity/)
    expect(() => parseArgs(['--origin'])).toThrow(/needs a URL/)
    expect(() => parseArgs(['--platform', '--write-env'])).toThrow(/nothing to write/)
    expect(parseArgs(['--write-env', '--no-install', '--sign', 'Me']).sign).toBe('Me')
  })
})

describe('the app it makes', () => {
  it('Grover (Dev).app with the dev ids and scheme in its Info.plist', () => {
    expect(appFolder(dev)).toBe('Grover (Dev).app')
    const plist = Object.fromEntries(plistValues(dev, '0.1.0').map(([k, , v]) => [k, v]))
    expect(plist).toEqual({
      CFBundleIdentifier: 'ai.trygrover.desktop.dev',
      CFBundleExecutable: 'Grover (Dev)',
      CFBundleName: 'Grover (Dev)',
      CFBundleDisplayName: 'Grover (Dev)',
      CFBundleShortVersionString: '0.1.0',
      CFBundleVersion: '0.1.0',
      CFBundleIconFile: 'icon.icns',
      NSAppleEventsUsageDescription: APPLE_EVENTS_USAGE,
      CFBundleURLTypes: JSON.stringify([
        { CFBundleURLName: 'ai.trygrover.desktop.dev', CFBundleURLSchemes: ['grover-dev'] },
      ]),
    })
  })

  it("the app shows the Grover icon, never Electron's", () => {
    expect(APP_ICON).toBe('icon.icns')
    expect(ELECTRON_ICON).toBe('electron.icns')
    const src = readFileSync(join(DESKTOP, 'scripts', 'dev-app.cjs'), 'utf8')
    expect(src).toContain('fs.rmSync(path.join(resources, ELECTRON_ICON)')
    expect(src).toContain("path.join(DESKTOP, 'build', flavour.icon)")
  })

  it('the main app says why it uses Apple Events, in every flavour', () => {
    // macOS attributes the Messages part's Automation request to the main app; without this key
    // tccd refuses the prompt unshown and texts.send stays needs_permission.
    for (const f of [FLAVOURS.dev, FLAVOURS.release]) {
      const plist = Object.fromEntries(plistValues(f, '0.1.0').map(([k, t, v]) => [k, [t, v]]))
      expect(plist['NSAppleEventsUsageDescription']).toEqual(['string', APPLE_EVENTS_USAGE])
    }
    expect(APPLE_EVENTS_USAGE).toMatch(/^Grover /)
  })

  it('Electron helpers move under the app id', () => {
    expect(helperBundleId('com.github.Electron.helper', dev.bundleId)).toBe(
      'ai.trygrover.desktop.dev.helper',
    )
    expect(helperBundleId('com.github.Electron.helper.Renderer', dev.bundleId)).toBe(
      'ai.trygrover.desktop.dev.helper.Renderer',
    )
    expect(helperBundleId('org.other', dev.bundleId)).toBe('ai.trygrover.desktop.dev.helper')
  })

  it('the app package names the support folder and Keychain item Electron uses', () => {
    expect(appPackageJson(dev, '0.1.0')).toEqual({
      name: 'grover-desktop-dev',
      productName: 'Grover (Dev)',
      version: '0.1.0',
      private: true,
      main: 'dist/main.js',
    })
    expect(appPackageJson(dev, '0.1.0').productName).toBe(dev.supportFolder)
    expect(appPackageJson(release, '0.1.0').productName).toBe(release.supportFolder)
  })

  it('the flavour and origin are fixed into the bundle; a plain bundle defines none', () => {
    expect(defines({ flavour: 'dev', origin: 'http://app.localhost:3000' })).toEqual({
      __GROVER_FLAVOUR__: '"dev"',
      __GROVER_ORIGIN__: '"http://app.localhost:3000"',
    })
    expect(defines()).toEqual({})
  })

  it('the version the app reports meets the desktop entry minimum (0.1.0)', () => {
    const pkg = JSON.parse(readFileSync(join(DESKTOP, 'package.json'), 'utf8')) as {
      version: string
    }
    const [maj = 0, min = 0] = pkg.version.split('.').map(Number)
    expect(maj > 0 || min >= 1).toBe(true)
  })
})

describe('reading and writing .env lines', () => {
  it('quotes and export are read as dotenv reads them', () => {
    expect(parseEnv('export A="x"\nB=\'y\'\n# C=z\n')).toEqual({ A: 'x', B: 'y' })
    // As task reads them: an inline comment is not part of the value, quoted or not.
    expect(
      parseEnv('A=http://x.localhost:3000 # mine\nD="v # kept" # c\nE: plain\nF=a#b\n'),
    ).toEqual({ A: 'http://x.localhost:3000', D: 'v # kept', E: 'plain', F: 'a#b' })
    expect(parseEnv('A=x\r\nB="y"\r\n')).toEqual({ A: 'x', B: 'y' })
  })

  it('writing replaces the last line of a name and adds the rest, leaving the others', () => {
    const text = '# keep\nA=\nA=old\nOTHER=1\n'
    const out = applyEnv(text, [
      { key: 'A', value: 'new', ok: false },
      { key: 'B', value: 'b', ok: false },
      { key: 'OTHER', value: '2', ok: true },
    ])
    expect(out).toContain('# keep\nA=\nA=new\nOTHER=1')
    expect(out).toContain('# pnpm desktop:dev-app: Grover (Dev) against local dev\nB=b\n')
    expect(parseEnv(out)).toEqual({ A: 'new', OTHER: '1', B: 'b' })
  })
})

describe('the next steps', () => {
  const base = {
    flavour: dev,
    origin: 'http://app.localhost:3000',
    app: '/Applications/Grover (Dev).app',
    signedWith: 'Grover Dev',
    texts: false,
    // The lines come from the local stack's own module (dev-env.cjs); any plan prints the same way.
    env: [
      { key: 'EXAMPLE_ORIGINS', value: 'http://app.localhost:3000', ok: false },
      { key: 'EXAMPLE_SET', value: 'x', ok: true },
    ],
    envWritten: false,
  }

  it('the .env lines are printed and the file is said to be unchanged', () => {
    const s = nextSteps(base)
    expect(s).toContain('nothing was changed')
    expect(s).toContain('EXAMPLE_ORIGINS=http://app.localhost:3000')
    expect(s).not.toContain('EXAMPLE_SET')
    expect(s).toContain('task dev:up')
    expect(s).toContain('right-click it in Finder, Open')
    expect(s).toContain('Developer > Pair with a Link from the Clipboard')
    expect(s).toContain('Use a test Apple ID')
  })

  it('with no plan (no local stack beside the script) no .env line is printed', () => {
    const s = nextSteps({ ...base, env: null })
    expect(s).not.toContain('.env')
    expect(s).toContain('task dev:up.')
  })

  it('written lines say so and name the backup', () => {
    expect(nextSteps({ ...base, envWritten: true })).toContain('.env.before-dev-app')
  })

  it('without the Messages part the steps say texts are not in this build, and why', () => {
    expect(nextSteps(base)).toMatch(/Texts: not in this build yet/)
    expect(nextSteps(base)).toMatch(/messages-part\.cjs/)
    expect(nextSteps(base)).not.toMatch(/phase \d/)
    expect(nextSteps(base)).not.toMatch(/Full Disk Access/)
    const withTexts = nextSteps({ ...base, texts: true })
    expect(withTexts).toMatch(/Full Disk Access/)
    // Full Disk Access goes to the app itself (macOS credits the part's access to it).
    expect(withTexts).toMatch(/Developer menu > Turn on Texts/)
    expect(withTexts).toMatch(/Full Disk Access to "Grover \(Dev\)", this app itself/)
    expect(withTexts).not.toMatch(/texts part|LoginItems/)
    expect(withTexts).toMatch(/Quit & Reopen/)
    expect(withTexts).toMatch(/Automation/)
  })

  it('an ad hoc build says how to keep the grants', () => {
    expect(nextSteps({ ...base, signedWith: '-' })).toContain('dev-identity.sh')
  })

  it('an ad hoc dev build says texts need the "Grover Dev" identity and how to make it', () => {
    expect(nextSteps({ ...base, signedWith: '-' })).toMatch(
      /Texts: not in this build: texts need the "Grover Dev" signing identity.*Run apps\/desktop\/scripts\/dev-identity\.sh once/,
    )
  })

  it('--platform says pairing works on the platform, and where texts come from', () => {
    const s = nextSteps({
      ...base,
      flavour: release,
      origin: 'https://app.trygrover.ai',
      env: null,
    })
    expect(s).toContain('pairing no longer waits on a local download address')
    expect(s).toContain('command-line install')
    expect(s).not.toContain('.env')
  })
})

describe('signing with the dev identity', () => {
  const H1 = 'A'.repeat(40)
  const H2 = 'B'.repeat(40)
  it('codesign gets the first valid "Grover Dev" by hash, never an ambiguous name', () => {
    const listing = [
      `  1) ${H2} "Apple Development: Someone (X)"`,
      `  2) ${H1} "Grover Dev"`,
      `  3) ${H2} "Grover Dev"`,
      '     3 valid identities found',
    ].join('\n')
    expect(identityHash(listing, 'Grover Dev')).toBe(H1)
    expect(identityHash('     0 valid identities found', 'Grover Dev')).toBeNull()
  })

  it('the certificate the Messages part pins is the signing identity’s; ad hoc has none', () => {
    const listing = `  1) ${H1} "Grover Dev"\n  2) ${H2} "Someone Else"\n     2 valid identities found`
    expect(certHashOf('-', listing)).toBeNull()
    expect(certHashOf(H1, listing)).toBe(H1)
    expect(certHashOf(H1.toLowerCase(), '')).toBe(H1)
    expect(certHashOf('Someone Else', listing)).toBe(H2)
    expect(certHashOf('Nobody', listing)).toBeNull()
    // dev-app.cjs resolves it before the part is built, and hands it to the part in ctx.
    const src = readFileSync(join(DESKTOP, 'scripts', 'dev-app.cjs'), 'utf8')
    const at = (s: string) => src.indexOf(s)
    expect(at('const named = signingIdentity(args.sign, flavour, listing)')).toBeGreaterThan(0)
    expect(at('const named = signingIdentity(args.sign, flavour, listing)')).toBeLessThan(
      at('part.buildMessagesPart(ctx)'),
    )
    // Signed with the pinned hash, and the signed app checked against the part's requirement.
    expect(src).toContain('const identity = certHash ?? named')
    expect(at('-R=${devPeerRequirement(flavour.bundleId, certHash)}')).toBeGreaterThan(
      at('sign(app, false)'),
    )
    expect(devPeerRequirement(dev.bundleId, H1)).toBe(
      `identifier "ai.trygrover.desktop.dev" and certificate leaf = H"${H1}"`,
    )
    // The same string the Swift part builds (ControlRequirement, .dev).
    expect(
      readFileSync(
        join(DESKTOP, 'native', 'messages', 'Sources', 'MessagesKit', 'Control.swift'),
        'utf8',
      ),
    ).toContain('identifier "\\#(devApp)" and certificate leaf = H"\\#(hash)"')
    expect(src).toContain(
      'const ctx = { flavour, origin, app, repo: REPO, desktop: DESKTOP, run, certHash }',
    )
  })
})

describe('the dev app’s Electron fuses', () => {
  /** A fake framework binary: one fuse wire per architecture, as Electron's universal build has. */
  const wire = (fuses: string) =>
    Buffer.concat([
      Buffer.from(FUSE_SENTINEL, 'latin1'),
      Buffer.from([1, fuses.length]),
      Buffer.from(fuses, 'latin1'),
    ])
  const binary = (fuses = '11110000') =>
    Buffer.concat([
      Buffer.alloc(64, 7),
      wire(fuses),
      Buffer.alloc(32, 9),
      wire(fuses),
      Buffer.alloc(8),
    ])

  it('the dev fuses are the release’s code-running ones: no run-as-node, NODE_OPTIONS or --inspect', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- the config is CommonJS data
    const config = require('./electron-builder.config.cjs') as {
      electronFuses: Record<string, boolean>
    }
    expect(DEV_FUSES).toEqual({
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
    })
    for (const [name, on] of Object.entries(DEV_FUSES)) expect(config.electronFuses[name]).toBe(on)
    // Electron's fuse order (FuseV1Options).
    expect(FUSE).toEqual({
      runAsNode: 0,
      enableCookieEncryption: 1,
      enableNodeOptionsEnvironmentVariable: 2,
      enableNodeCliInspectArguments: 3,
    })
  })

  it('every wire of a universal binary is set; the other fuses keep their state', () => {
    const buf = binary()
    expect(setFuses(buf, DEV_FUSES)).toBe(2)
    expect(readFuses(buf)).toEqual([
      { ...DEV_FUSES, enableCookieEncryption: true },
      { ...DEV_FUSES, enableCookieEncryption: true },
    ])
    // Byte for byte: fuses 0, 2 and 3 are '0', the rest as they were, nothing else moved.
    const want = binary('01000000')
    expect(buf.equals(want)).toBe(true)
  })

  it('no wire, another wire version, a removed fuse or a short wire stops the build', () => {
    expect(() => setFuses(Buffer.alloc(100), DEV_FUSES)).toThrow(/fuse wire/)
    const v2 = binary()
    v2[64 + FUSE_SENTINEL.length] = 2
    expect(() => setFuses(v2, DEV_FUSES)).toThrow(/version 2/)
    expect(() => setFuses(binary('1r110000'), { enableCookieEncryption: false })).toThrow(/removed/)
    expect(() => setFuses(binary('11'), DEV_FUSES)).toThrow(/isn't in this Electron/)
    expect(() => setFuses(binary(), { nope: true })).toThrow(/unknown fuse/)
  })

  it('the fuses are set in the framework binary before the app is signed, and read back', () => {
    expect(fuseBinary('/A/G.app')).toBe(
      '/A/G.app/Contents/Frameworks/Electron Framework.framework/Electron Framework',
    )
    const src = readFileSync(join(DESKTOP, 'scripts', 'dev-app.cjs'), 'utf8')
    expect(src.indexOf('  fuseApp(app)\n')).toBeGreaterThan(0)
    expect(src.indexOf('  fuseApp(app)\n')).toBeLessThan(src.indexOf('sign(app, true)'))
    expect(src).toContain('if (wrong.length) throw new Error("Electron\'s fuses didn\'t take")')
  })
})
