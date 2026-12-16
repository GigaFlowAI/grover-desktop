import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FLAVOURS } from './flavour.cjs'
import {
  PART_IN_APP,
  buildMessagesPart,
  builtListenerCheck,
  builtPart,
  builtReleasePart,
  listenerCheckPath,
  listenerSignStep,
  partBuildArgs,
  partPath,
  partProblem,
  partSignSteps,
  partSigningProblem,
  pinCertStep,
  signMessagesPart,
  type PartContext,
} from './messages-part.cjs'

// the Messages part in the
// dev build, `pnpm desktop:dev-app`'s seam with the Messages part's build. The build itself (swift, lipo, codesign)
// runs only on a Mac; these check what it is asked to do, with a fake `run`.
const { dev, release } = FLAVOURS
const BUILD = __dirname
const DESKTOP = join(BUILD, '..')
const read = (...p: string[]) => readFileSync(join(DESKTOP, ...p), 'utf8')

type Call = { cmd: string; args: readonly string[] }

/** The "Grover Dev" certificate's SHA-1, as `security find-identity` prints it. */
const CERT = '0123456789ABCDEF0123456789ABCDEF01234567'

function fakeCtx(flavour = dev, bundleId = dev.messagesBundleId, certHash: string | null = CERT) {
  const app = mkdtempSync(join(tmpdir(), 'messages-part-'))
  const calls: Call[] = []
  const ctx: PartContext = {
    flavour,
    origin: flavour.origin,
    app,
    repo: join(DESKTOP, '..', '..'),
    desktop: DESKTOP,
    run: (cmd, args) => {
      calls.push({ cmd, args })
      return cmd === 'plutil' ? `${bundleId}\n` : ''
    },
    certHash,
  }
  return { ctx, calls, done: () => rmSync(app, { recursive: true, force: true }) }
}

describe('the dev build gets the Messages part, built for its own host', () => {
  it('the dev part is built with --dev and the origin as host[:port]', () => {
    expect(partBuildArgs(dev, 'http://app.localhost:3000')).toEqual(['--dev', 'app.localhost:3000'])
    expect(partBuildArgs(dev, 'http://localhost')).toEqual(['--dev', 'localhost'])
  })

  it('a release build made here gets no part (it answers only its own signed team)', () => {
    expect(partBuildArgs(release, release.origin)).toBeNull()
  })

  it('the part sits at Contents/Library/LoginItems/Grover.app, as the packaged app has it', () => {
    expect(PART_IN_APP).toEqual(['Contents', 'Library', 'LoginItems', 'Grover.app'])
    expect(partPath('/x/Grover (Dev).app')).toBe(
      '/x/Grover (Dev).app/Contents/Library/LoginItems/Grover.app',
    )
    const builder = read('build', 'electron-builder.config.cjs')
    expect(builder).toContain("to: 'Library/LoginItems/Grover.app'")
    // The dev part has its own output folder: the release package (`extraFiles`) never takes it.
    expect(builtPart(DESKTOP)).toBe(join(DESKTOP, 'dist', 'messages-dev', 'Grover.app'))
    expect(builder).toContain("from: 'dist/messages/Grover.app'")
  })

  it('a part whose bundle id is not the flavour’s is refused', () => {
    expect(partProblem(dev, 'ai.trygrover.desktop.dev.messages')).toBeNull()
    expect(partProblem(dev, 'ai.trygrover.desktop.messages')).toMatch(/not ai\.trygrover/)
    expect(partProblem(dev, '')).toMatch(/missing its bundle id/)
  })
})

describe('buildMessagesPart with a fake run', () => {
  it('the dev build runs build.sh --dev, checks the id and copies the part in', async () => {
    const { ctx, calls, done } = fakeCtx()
    try {
      await expect(buildMessagesPart(ctx)).resolves.toBe(true)
      expect(calls.map((c) => c.cmd)).toEqual(['bash', 'plutil', 'ditto', 'plutil', 'ditto'])
      expect(calls[0]?.args).toEqual([
        join(DESKTOP, 'build', 'messages', 'build.sh'),
        '--dev',
        'app.localhost:3000',
      ])
      expect(calls[2]?.args).toEqual([builtPart(DESKTOP), partPath(ctx.app)])
    } finally {
      done()
    }
  })

  it('the listener check is copied to Contents/Resources, where the app loads it', async () => {
    const { ctx, calls, done } = fakeCtx()
    try {
      await buildMessagesPart(ctx)
      expect(calls[4]?.args).toEqual([builtListenerCheck(DESKTOP), listenerCheckPath(ctx.app)])
      expect(builtListenerCheck(DESKTOP)).toBe(
        join(DESKTOP, 'dist', 'native', 'listener-check.node'),
      )
      expect(listenerCheckPath('/x/G.app')).toBe('/x/G.app/Contents/Resources/listener-check.node')
      // The same path the provider loads it from (process.resourcesPath) and the packaged app has.
      const provider = read('src', 'main', 'capabilities', 'macos', 'provider.ts')
      expect(provider).toContain("join(process.resourcesPath, 'listener-check.node')")
      expect(read('build', 'electron-builder.config.cjs')).toContain(
        "to: 'Resources/listener-check.node'",
      )
      // build.sh makes it, so a dev build always has one to copy.
      expect(read('build', 'messages', 'build.sh')).toContain(
        '"$DESKTOP/native/listener-check/build.sh"',
      )
    } finally {
      done()
    }
  })

  it('a built part with the release id stops the build', async () => {
    const { ctx, calls, done } = fakeCtx(dev, 'ai.trygrover.desktop.messages')
    try {
      await expect(buildMessagesPart(ctx)).rejects.toThrow(/not ai\.trygrover\.desktop\.dev/)
      expect(calls.map((c) => c.cmd)).not.toContain('ditto')
    } finally {
      done()
    }
  })

  it('the copied part pins the app’s certificate in its Info.plist before it is signed', async () => {
    const { ctx, calls, done } = fakeCtx()
    try {
      await buildMessagesPart(ctx)
      const pin = pinCertStep(partPath(ctx.app), CERT)
      expect(pin).toEqual([
        '-replace',
        'GroverDevCertHash',
        '-string',
        CERT,
        join(partPath(ctx.app), 'Contents', 'Info.plist'),
      ])
      // After the copy (into the app's part, never the built one), before anything is signed.
      expect(calls[3]).toEqual({ cmd: 'plutil', args: pin })
      expect(calls.some((c) => c.cmd === 'codesign')).toBe(false)
      // The Swift part reads that key into its peer requirement.
      expect(read('native', 'messages', 'Sources', 'Grover', 'Part.swift')).toContain(
        'devCertHash: Self.info("GroverDevCertHash")',
      )
    } finally {
      done()
    }
  })

  it('an ad hoc dev build gets no part (no certificate to pin) and is told to run dev-identity.sh', async () => {
    for (const certHash of [null, '', 'Grover Dev', CERT.toLowerCase(), `${CERT}0`]) {
      expect(partSigningProblem(certHash)).toMatch(/run apps\/desktop\/scripts\/dev-identity\.sh/)
      const { ctx, calls, done } = fakeCtx(dev, dev.messagesBundleId, certHash)
      const log = jest.spyOn(console, 'log').mockImplementation(() => undefined)
      try {
        await expect(buildMessagesPart(ctx)).resolves.toBe(false)
        expect(calls).toEqual([])
        expect(log.mock.calls.flat().join('\n')).toMatch(/no texts in this build.*dev-identity\.sh/)
      } finally {
        log.mockRestore()
        done()
      }
    }
    expect(partSigningProblem(CERT)).toBeNull()
  })

  it('a release build runs nothing and has no texts', async () => {
    const { ctx, calls, done } = fakeCtx(release)
    try {
      await expect(buildMessagesPart(ctx)).resolves.toBe(false)
      expect(calls).toEqual([])
    } finally {
      done()
    }
  })

  it('a release packaged for the installer gets the release part, built ad hoc and left unpinned', async () => {
    expect(partBuildArgs(release, release.origin, true)).toEqual([])
    expect(partBuildArgs(dev, dev.origin, true)).toEqual(['--dev', 'app.localhost:3000'])
    const { ctx, calls, done } = fakeCtx(release, release.messagesBundleId, null)
    try {
      await expect(buildMessagesPart({ ...ctx, packaging: true })).resolves.toBe(true)
      // build.sh with no arguments: the release ids and the platform host, signed ad hoc.
      expect(calls[0]?.args.slice(1)).toEqual([])
      expect(calls[2]).toEqual({
        cmd: 'ditto',
        args: [builtReleasePart(DESKTOP), partPath(ctx.app)],
      })
      // No pin here (the installer writes this Mac's certificate), nothing signed.
      expect(calls.some((c) => c.args.includes('GroverDevCertHash'))).toBe(false)
      expect(calls.some((c) => c.args.includes('GroverCertHash'))).toBe(false)
      expect(calls.some((c) => c.cmd === 'codesign')).toBe(false)
      expect(calls.at(-1)?.args).toEqual([builtListenerCheck(DESKTOP), listenerCheckPath(ctx.app)])
    } finally {
      done()
    }
  })

  it('a packaged release part with the dev id stops the build', async () => {
    const { ctx, done } = fakeCtx(release, dev.messagesBundleId, null)
    try {
      await expect(buildMessagesPart({ ...ctx, packaging: true })).rejects.toThrow(
        /not ai\.trygrover\.desktop\.messages/,
      )
    } finally {
      done()
    }
  })
})

describe('signMessagesPart signs inside out with the part’s own entitlements', () => {
  it('node, the launcher, then the part; hardened runtime and its entitlements each', () => {
    const part = '/a/Grover (Dev).app/Contents/Library/LoginItems/Grover.app'
    const steps = partSignSteps(part, 'ABC123', BUILD)
    expect(steps.map((s) => s[s.length - 1])).toEqual([
      `${part}/Contents/MacOS/node`,
      `${part}/Contents/MacOS/Grover`,
      part,
    ])
    for (const s of steps) {
      expect(s).toEqual(expect.arrayContaining(['--force', '--options', 'runtime', 'ABC123']))
      expect(s[s.indexOf('--sign') + 1]).toBe('ABC123')
    }
    expect(steps[0]?.[steps[0].indexOf('--entitlements') + 1]).toBe(
      join(BUILD, 'messages', 'node.entitlements'),
    )
    expect(steps[2]?.[steps[2].indexOf('--entitlements') + 1]).toBe(
      join(BUILD, 'messages', 'launcher.entitlements'),
    )
  })

  it('the part is verified after it is signed', async () => {
    const { ctx, calls, done } = fakeCtx()
    try {
      await signMessagesPart(ctx, '-')
      expect(calls.map((c) => c.args[0])).toEqual([
        '--force',
        '--force',
        '--force',
        '--verify',
        '--force',
      ])
      expect(calls[3]?.args).toEqual(['--verify', '--strict', partPath(ctx.app)])
      // the addon is signed with the app's identity, no part entitlements.
      expect(calls[4]?.args).toEqual(listenerSignStep(ctx.app, '-'))
      expect(listenerSignStep('/a', 'ID')).toEqual([
        '--force',
        '--timestamp=none',
        '--sign',
        'ID',
        '/a/Contents/Resources/listener-check.node',
      ])
    } finally {
      done()
    }
  })
})

describe('the dev part’s ids are the dev flavour’s, on both sides', () => {
  it('build.sh --dev compiles GROVER_DEV in its own folder with the dev bundle id', () => {
    const sh = read('build', 'messages', 'build.sh')
    expect(sh).toContain('SWIFT_DEV=(-Xswiftc -DGROVER_DEV)')
    expect(sh).toContain('SCRATCH="$DESKTOP/native/messages/.build-dev"')
    expect(sh).toContain(`BUNDLE_ID="${dev.messagesBundleId}"`)
    expect(sh).toContain('plutil -replace CFBundleIdentifier -string "$BUNDLE_ID"')
    expect(sh).toContain('plutil -replace GroverHost -string "$DEV_HOST"')
    expect(sh).toMatch(/--dev is signed by build\/messages-part\.cjs/)
    expect(sh).toContain('OUT="$DESKTOP/dist/messages-dev"')
  })

  it('the dev part bundles the core with its own folder and ignores GROVER_TEAM_ID', () => {
    const sh = read('build', 'messages', 'build.sh')
    expect(sh).toContain('CORE_DEV=(--dev)')
    expect(sh).toContain('bundle.mjs" ${CORE_DEV[@]+"${CORE_DEV[@]}"}')
    expect(sh).toMatch(/elif \[ -n "\$DEV_HOST" \]; then\n\s+TEAM_ID="TEAMID"/)
  })

  it('build.sh --dev takes only a host on this Mac', () => {
    const sh = read('build', 'messages', 'build.sh')
    const re = /LOCAL_HOST_RE='([^']+)'/.exec(sh)?.[1]
    expect(re).toBeDefined()
    const ok = new RegExp(re!)
    for (const h of ['app.localhost:3000', 'localhost', 'localhost:4000', '127.0.0.1:3000'])
      expect(ok.test(h)).toBe(true)
    for (const h of ['--sign', 'app.trygrover.ai', 'localhost.evil.com', 'http://localhost', ''])
      expect(ok.test(h)).toBe(false)
  })

  it('only the dev part allows plain http to *.localhost (App Transport Security)', () => {
    const sh = read('build', 'messages', 'build.sh')
    const ats = sh.indexOf('plutil -insert NSAppTransportSecurity')
    expect(ats).toBeGreaterThan(
      sh.indexOf('if [ -n "$DEV_HOST" ]; then\n  plutil -replace GroverHost'),
    )
    expect(sh).toContain(
      '"localhost":{"NSIncludesSubdomains":true,"NSExceptionAllowsInsecureHTTPLoads":true}',
    )
    expect(read('build', 'messages', 'Info.plist')).not.toContain('NSAppTransportSecurity')
  })

  it('the Swift part keeps the dev flavour’s Keychain item, folder and app id', () => {
    const swift = (f: string) => read('native', 'messages', 'Sources', 'MessagesKit', f)
    const policy = swift('HostPolicy.swift')
    expect(policy).toContain(
      `build == .dev ? "${dev.messagesBundleId}" : "${release.messagesBundleId}"`,
    )
    expect(policy).toContain(`build == .dev ? "${dev.supportFolder}" : "${release.supportFolder}"`)
    expect(dev.keychainServices).toContain(dev.messagesBundleId)
    const control = swift('Control.swift')
    expect(control).toContain(`devApp = "${dev.bundleId}"`)
    expect(control).toContain(`releaseApp = "${release.bundleId}"`)
  })

  it('dev-app.cjs calls this file through its seam', () => {
    const devApp = read('scripts', 'dev-app.cjs')
    expect(devApp).toContain("path.join(DESKTOP, 'build', 'messages-part.cjs')")
    expect(devApp).toContain('part.buildMessagesPart(ctx)')
    expect(devApp).toContain('part.signMessagesPart(ctx, identity)')
  })

  it('the app is signed deep, then the part and addon, then sealed, then verified', () => {
    const devApp = read('scripts', 'dev-app.cjs')
    const at = (s: string) => devApp.indexOf(s)
    const order = [
      'sign(app, true)',
      'await part.signMessagesPart(ctx, identity)',
      'sign(app, false)',
      "run('codesign', ['--verify', '--deep', '--strict', app])",
    ].map(at)
    expect(order.every((i) => i > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })
})
