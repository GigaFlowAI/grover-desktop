import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_ENTRIES, EXTERNAL } from '../scripts/bundle.cjs'
import { nodePtyFiles } from '../scripts/dev-app.cjs'
import { parseArgs, rebuildArgs } from '../scripts/pty-rebuild.cjs'
import { APPLE_EVENTS_USAGE } from './flavour.cjs'
import { MAIN_VIEW_PERMISSIONS } from '../src/main/shell/permissions.rules'

// the
// package's shape, read from the electron-builder config, both Info.plists and the entitlements.
// The built tree itself is checked on a Mac (status/phases/015.md).

const BUILD = __dirname
const read = (f: string): string => readFileSync(join(BUILD, f), 'utf8')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the config is CommonJS data
const config = require('./electron-builder.config.cjs') as {
  appId: string
  productName: string
  mac: {
    extraFiles: { from: string; to: string }[]
    entitlements: string
    entitlementsInherit: string
    extendInfo?: Record<string, unknown>
  }
  win: Record<string, unknown>
  linux: Record<string, unknown>
} & Record<string, unknown>

/** A plist's top-level keys: string values, `true`/`false`, or `array`/`dict` for the rest. */
function plist(src: string): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {}
  const body = src.replace(/<!--[\s\S]*?-->/g, '')
  for (const m of body.matchAll(
    /<key>([^<]+)<\/key>\s*(<string>([^<]*)<\/string>|<(true|false)\/>|<(array|dict)>)/g,
  ))
    out[m[1]!] = m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] === 'true' : m[5]!
  return out
}
const part = plist(read('messages/Info.plist'))
const NODE_PTY_UNPACKED = 'Contents/Resources/app.asar.unpacked/node_modules/node-pty'

describe('the Messages part is Grover, nested in the one app', () => {
  it('the app is one .app; the part is its login item, in the mac target only', () => {
    expect(config.appId).toBe('ai.trygrover.desktop')
    expect(config.productName).toBe('Grover')
    expect(config.mac.extraFiles).toEqual([
      { from: 'dist/messages/Grover.app', to: 'Library/LoginItems/Grover.app' },
      { from: 'dist/native/listener-check.node', to: 'Resources/listener-check.node' },
    ])
  })

  it('its name is Grover and only its bundle id differs', () => {
    expect(part['CFBundleName']).toBe('Grover')
    expect(part['CFBundleDisplayName']).toBe('Grover')
    expect(part['CFBundleExecutable']).toBe('Grover')
    expect(part['CFBundleIdentifier']).toBe('ai.trygrover.desktop.messages')
    expect(part['LSUIElement']).toBe(true)
    expect(part['LSMinimumSystemVersion']).toBe('14.0')
    const words = read('messages/Info.plist') + read('electron-builder.config.cjs')
    // The retired names, spelled apart so this file doesn't say them.
    const retired = ['Helper', 'Messages'].map((w) => `Grover ${w}`)
    for (const name of retired) expect(words).not.toContain(name)
  })

  it('the fuses stop the signed app from running other code (the part trusts its signature)', () => {
    expect(config['electronFuses']).toMatchObject({
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      onlyLoadAppFromAsar: true,
    })
  })

  it('the outer signing leaves the part as build.sh signed it; the universal merge keeps its lipo files', () => {
    const mac = config.mac as unknown as { signIgnore: string[]; x64ArchFiles: string }
    expect(mac.signIgnore).toEqual(['Contents/Library/LoginItems/'])
    expect(mac.x64ArchFiles).toBe(
      '{Contents/Library/LoginItems/**,Contents/Resources/listener-check.node,' +
        `${NODE_PTY_UNPACKED}/**/*.node,${NODE_PTY_UNPACKED}/**/spawn-helper}`,
    )
  })

  it('the listener check is built with the part, universal, and signed with the app', () => {
    const sh = read('messages/build.sh')
    expect(sh).toContain('"$DESKTOP/native/listener-check/build.sh"')
    const addon = readFileSync(join(BUILD, '..', 'native', 'listener-check', 'build.sh'), 'utf8')
    expect(addon).toContain('-arch arm64 -arch x86_64 -bundle')
    expect(addon).toContain('"$OUT/listener-check.node"')
    // Not under the part (signIgnore): the outer signing signs it with the app's identity.
    const mac = config.mac as unknown as { signIgnore: string[] }
    expect(mac.signIgnore.some((p) => 'Contents/Resources/listener-check.node'.startsWith(p))).toBe(
      false,
    )
  })

  it('the part has no URL scheme', () => {
    expect(part['CFBundleURLTypes']).toBeUndefined()
  })

  it('the host is fixed at build: the platform host, never a localhost', () => {
    expect(part['GroverHost']).toBe('app.trygrover.ai')
  })

  it('the Windows and Linux targets carry no login item, core or Node', () => {
    const others = JSON.stringify({ win: config.win, linux: config.linux, files: config['files'] })
    expect(others).not.toMatch(/LoginItems|core\.js|messages|node-pin|\bnode\b/)
    expect(config['extraFiles']).toBeUndefined()
    expect(config['extraResources']).toBeUndefined()
  })

  it('the build script puts the launcher and Node in MacOS/ and only core.js and the icon in Resources/', () => {
    const sh = read('messages/build.sh')
    expect(sh).toContain('"$APP/Contents/MacOS/Grover"')
    expect(sh).toContain('"$APP/Contents/MacOS/node"')
    expect(sh).toContain('"$APP/Contents/Resources/core.js"')
    const resources = sh.match(/Contents\/Resources\/[\w.]+/g) ?? []
    expect(resources.filter((p) => !p.endsWith('core.js') && !p.endsWith('Grover.icns'))).toEqual(
      [],
    )
  })

  it('the app and its texts part show the Grover icon; the dev build its own', () => {
    const mac = config.mac as { icon?: string }
    expect(mac.icon).toBe('build/icon.icns')
    expect(part['CFBundleIconFile']).toBe('Grover.icns')
    const sh = read('messages/build.sh')
    expect(sh).toContain('ICON="$HERE/../icon.icns"')
    expect(sh).toContain('ICON="$HERE/../icon-dev.icns"')
    expect(sh).toContain('cp "$ICON" "$APP/Contents/Resources/Grover.icns"')
    // The files themselves: written and checked by the brand tooling.
    for (const f of ['icon.icns', 'icon-dev.icns'])
      expect(readFileSync(join(BUILD, f)).subarray(0, 4).toString('latin1')).toBe('icns')
  })
})

describe('usage strings and entitlements on the part and the main app', () => {
  it('the part says why it uses Apple Events; nothing about Contacts', () => {
    expect(part['NSAppleEventsUsageDescription']).toBe(APPLE_EVENTS_USAGE)
    expect(part['NSContactsUsageDescription']).toBeUndefined()
  })

  it('the launcher may send Apple Events, and nothing else', () => {
    expect(Object.keys(plist(read('messages/launcher.entitlements')))).toEqual([
      'com.apple.security.automation.apple-events',
    ])
  })

  it("Node gets V8's JIT, never dyld variables or library validation off", () => {
    const node = plist(read('messages/node.entitlements'))
    expect(node['com.apple.security.cs.allow-jit']).toBe(true)
    expect(node['com.apple.security.cs.allow-dyld-environment-variables']).toBeUndefined()
    expect(node['com.apple.security.cs.disable-library-validation']).toBeUndefined()
    expect(node['com.apple.security.personal-information.addressbook']).toBeUndefined()
  })

  it('the main app says why it uses Apple Events, and may send them; nothing about Contacts', () => {
    // macOS attributes the part's Automation request to the main app: without the key tccd
    // refuses the prompt unshown, and under the hardened runtime the app needs the entitlement.
    expect(config.mac.extendInfo?.['NSAppleEventsUsageDescription']).toBe(APPLE_EVENTS_USAGE)
    expect(JSON.stringify(config.mac.extendInfo ?? {})).not.toMatch(/NSContacts/)
    expect(config.mac.entitlements).toBe('build/entitlements.mac.plist')
    const app = plist(read('entitlements.mac.plist'))
    expect(app['com.apple.security.automation.apple-events']).toBe(true)
    expect(app['com.apple.security.cs.allow-jit']).toBe(true)
    expect(Object.keys(app).sort()).toEqual([
      'com.apple.security.automation.apple-events',
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.device.audio-input',
      'com.apple.security.device.camera',
    ])
  })

  it('what the main view may use on the Mac (calls: the microphone, the camera), the hardened app may too', () => {
    // Chromium's `media` is both; without the entitlement macOS refuses a hardened app unasked.
    expect(MAIN_VIEW_PERMISSIONS).toContain('media')
    const app = plist(read('entitlements.mac.plist'))
    expect(app['com.apple.security.device.audio-input']).toBe(true)
    expect(app['com.apple.security.device.camera']).toBe(true)
    // A tab's own renderer never gets them: macOS asks for, and credits, the app.
    expect(read('entitlements.helpers.plist')).not.toMatch(/security\.device\./)
  })

  it("Electron's helpers (renderers) get JIT only, never Apple Events or Contacts", () => {
    expect(config.mac.entitlementsInherit).toBe('build/entitlements.helpers.plist')
    const helpers = read('entitlements.helpers.plist').replace(/<!--[\s\S]*?-->/g, '')
    expect(helpers).not.toMatch(/apple-events|addressbook|disable-library-validation|dyld/)
    expect(Object.keys(plist(helpers)).sort()).toEqual([
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
    ])
  })

  it('the part is signed inside out: node, then the launcher, then the part', () => {
    const sh = read('messages/build.sh')
    const at = (s: string): number => sh.lastIndexOf(s)
    const signNode = at('--sign "$IDENTITY" "$APP/Contents/MacOS/node"')
    const signLauncher = at('--sign "$IDENTITY" "$APP/Contents/MacOS/Grover"')
    const signPart = at('--sign "$IDENTITY" "$APP"\n')
    expect(signNode).toBeGreaterThan(0)
    expect(signNode).toBeLessThan(signLauncher)
    expect(signLauncher).toBeLessThan(signPart)
  })
})

// node-pty ships in the mac app for each PTY's process.
// The sandbox that runs these specs is Linux: the package's shape is read here, and the built,
// signed app is checked on a Mac. electron-builder.config.cjs is declarative only (nothing runs
// electron-builder); the release app is built by scripts/release-app.cjs, whose merge of node-pty
// release-app.rules.spec.ts checks.
describe('node-pty is packaged, unpacked, universal and signed', () => {
  const mac = config.mac as unknown as {
    files: string[]
    asarUnpack: string[]
    x64ArchFiles: string
  }

  it('the PTY entry ships, the session host’s does not, and node-pty is outside every bundle', () => {
    expect(config['files']).not.toContain('dist/session-host.js')
    expect(DEFAULT_ENTRIES['session-host']).toBeUndefined()
    expect(config['files']).toContain('dist/pty-host.js')
    expect(DEFAULT_ENTRIES['pty-host']).toBe('src/main/pty/pty-entry.ts')
    expect(EXTERNAL).toEqual(['electron', 'node-pty'])
  })

  it('the mac app carries node-pty (not its sources or Windows binaries), unpacked from the asar', () => {
    expect(mac.files).toEqual([
      'node_modules/node-pty/**',
      '!node_modules/node-pty/{src,deps,third_party,scripts,typings}/**',
      '!node_modules/node-pty/prebuilds/win32-*/**',
      'dist/canvas-server/**',
    ])
    expect(mac.asarUnpack).toEqual(['node_modules/node-pty/**', 'dist/canvas-server/**'])
  })

  it('the mac app carries the canvas server unpacked (the bundled Node runs it); no other target does', () => {
    expect(mac.files).toContain('dist/canvas-server/**')
    expect(mac.asarUnpack).toContain('dist/canvas-server/**')
    expect(config['files']).not.toContain('dist/canvas-server/**')
    const script = readFileSync(join(BUILD, '..', 'scripts', 'dev-app.cjs'), 'utf8')
    expect(script).toContain("path.join(stage, 'canvas-server')")
  })

  it('both halves of the universal build have node-pty’s binaries, so the merge leaves them be', () => {
    expect(mac.x64ArchFiles).toContain(`${NODE_PTY_UNPACKED}/**/*.node`)
    expect(mac.x64ArchFiles).toContain(`${NODE_PTY_UNPACKED}/**/spawn-helper`)
  })

  it('the release build copies node-pty’s JavaScript and both darwin prebuilds, spawn-helper executable', () => {
    expect(nodePtyFiles('/np').map((f) => f.rel)).toEqual([
      'package.json',
      'lib',
      join('prebuilds', 'darwin-arm64'),
      join('prebuilds', 'darwin-x64'),
    ])
    const script = readFileSync(join(BUILD, '..', 'scripts', 'dev-app.cjs'), 'utf8')
    expect(script).not.toContain("'session-host.js'")
    expect(script).toContain("'pty-host.js'")
    expect(script).toMatch(
      /chmodSync\(path\.join\(dest, 'prebuilds', `darwin-\$\{a\}`, 'spawn-helper'\), 0o755\)/,
    )
  })

  it('the Electron ABI rebuild step builds node-pty against Electron’s headers for an arch', () => {
    expect(rebuildArgs('39.2.0', 'x64')).toEqual([
      'rebuild',
      '--release',
      '--runtime=electron',
      '--target=39.2.0',
      '--arch=x64',
      '--dist-url=https://electronjs.org/headers',
    ])
    expect(parseArgs(['--arch', 'arm64']).arch).toBe('arm64')
    expect(() => parseArgs(['--arch', 'ia32'])).toThrow()
  })
})
