import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DEV_FUSES } from '../scripts/dev-app.cjs'
import {
  ARCHS,
  ZIP,
  checksumLine,
  electronAsset,
  fusesProblem,
  isMachO,
  mergeUniversal,
  parseArgs,
  shaFor,
} from '../scripts/release-app.cjs'

// the release app for the command-line installer.
// The build itself (Electron's apps, lipo, swift, codesign) runs only on a Mac (the public
// repository's release workflow); these check its pure parts, and join two fake apps with a fake
// lipo.

const MACHO = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 1, 2, 3])
const MACHO_X64 = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 9, 9, 9])

describe('the release build’s command line and files', () => {
  it('--out, defaulting to dist/release', () => {
    expect(parseArgs([]).out).toBe(resolve(__dirname, '..', 'dist', 'release'))
    expect(parseArgs(['--', '--out', 'x']).out).toBe(resolve('x'))
    expect(() => parseArgs(['--sign', 'x'])).toThrow(/unknown option --sign/)
    expect(() => parseArgs(['--out'])).toThrow(/--out needs a folder/)
  })

  it('both architectures, from Electron’s own release with its SHASUMS256.txt', () => {
    expect(ARCHS).toEqual(['arm64', 'x64'])
    expect(electronAsset('45.6.1', 'x64')).toEqual({
      file: 'electron-v45.6.1-darwin-x64.zip',
      url: 'https://github.com/electron/electron/releases/download/v45.6.1/electron-v45.6.1-darwin-x64.zip',
      sums: 'https://github.com/electron/electron/releases/download/v45.6.1/SHASUMS256.txt',
    })
    const a = 'a'.repeat(64)
    const b = 'b'.repeat(64)
    const sums = `${a} *electron-v1-darwin-arm64.zip\n${b} *electron-v1-darwin-x64.zip\n`
    expect(shaFor(sums, 'electron-v1-darwin-x64.zip')).toBe(b)
    expect(shaFor(sums, 'electron-v1-darwin-x64.zip.bak')).toBeNull()
    expect(shaFor(`${a}  plain.zip`, 'plain.zip')).toBe(a)
  })

  it('the zip and its checksum line, as `shasum -a 256 -c` and the installer read them', () => {
    expect(ZIP).toBe('Grover-mac.zip')
    expect(checksumLine('c'.repeat(64), ZIP)).toBe(`${'c'.repeat(64)}  Grover-mac.zip\n`)
  })

  it('every architecture’s fuse wire holds the release’s fuses', () => {
    const good = { ...DEV_FUSES, enableCookieEncryption: false }
    expect(fusesProblem([good, good], 2)).toBeNull()
    expect(fusesProblem([good], 2)).toMatch(/expected 2 fuse wires, found 1/)
    expect(fusesProblem([good, { ...good, runAsNode: true }], 2)).toMatch(/runAsNode is true/)
    expect(DEV_FUSES).toEqual({
      runAsNode: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
    })
  })
})

describe('two apps, one per architecture, joined into one', () => {
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  /** A fake app: `files` (path → bytes or a link target) under `root`. */
  function app(root: string, files: Record<string, Buffer | { link: string }>) {
    for (const [p, v] of Object.entries(files)) {
      const at = join(root, p)
      mkdirSync(join(at, '..'), { recursive: true })
      if (Buffer.isBuffer(v)) writeFileSync(at, v, { mode: p.includes('MacOS') ? 0o755 : 0o644 })
      else symlinkSync(v.link, at)
    }
  }

  it('the same files are copied, Mach-O pairs lipo’d, links kept, per-arch snapshots both kept', () => {
    dir = mkdtempSync(join(tmpdir(), 'release-merge-'))
    const res = 'G.app/Contents/Frameworks/E.framework/Versions/A/Resources'
    const common = {
      'G.app/Contents/Info.plist': Buffer.from('<plist/>'),
      'G.app/Contents/Frameworks/E.framework/Resources': { link: 'Versions/Current/Resources' },
    }
    app(join(dir, 'a'), {
      ...common,
      'G.app/Contents/MacOS/G': MACHO,
      [`${res}/v8_context_snapshot.arm64.bin`]: Buffer.from('arm'),
    })
    app(join(dir, 'b'), {
      ...common,
      'G.app/Contents/MacOS/G': MACHO_X64,
      [`${res}/v8_context_snapshot.x86_64.bin`]: Buffer.from('x86'),
    })
    const lipos: string[][] = []
    const out = join(dir, 'out')
    const done = mergeUniversal(join(dir, 'a'), join(dir, 'b'), out, (a, b, dest) => {
      lipos.push([a, b, dest])
      writeFileSync(dest, Buffer.concat([readFileSync(a), readFileSync(b)]))
    })
    expect(done.joined).toEqual(['G.app/Contents/MacOS/G'])
    expect(done.oneArch).toEqual([
      `${res}/v8_context_snapshot.arm64.bin`,
      `${res}/v8_context_snapshot.x86_64.bin`,
    ])
    expect(lipos).toEqual([
      [
        join(dir, 'a', 'G.app/Contents/MacOS/G'),
        join(dir, 'b', 'G.app/Contents/MacOS/G'),
        join(out, 'G.app/Contents/MacOS/G'),
      ],
    ])
    expect(statSync(join(out, 'G.app/Contents/MacOS/G')).mode & 0o777).toBe(0o755)
    expect(readFileSync(join(out, 'G.app/Contents/Info.plist'), 'utf8')).toBe('<plist/>')
    expect(readlinkSync(join(out, 'G.app/Contents/Frameworks/E.framework/Resources'))).toBe(
      'Versions/Current/Resources',
    )
  })

  it('anything that differs and isn’t a Mach-O pair, or is in one build only, stops the build', () => {
    const cases: [
      Record<string, Buffer | { link: string }>,
      Record<string, Buffer | { link: string }>,
      RegExp,
    ][] = [
      [
        { 'x/Info.plist': Buffer.from('a') },
        { 'x/Info.plist': Buffer.from('b') },
        /isn't a Mach-O/,
      ],
      [{ 'x/extra.js': Buffer.from('a') }, {}, /only one architecture has x\/extra\.js/],
      [{ 'x/l': { link: 'a' } }, { 'x/l': { link: 'b' } }, /links differently/],
      [{ 'x/l': { link: 'a' } }, { 'x/l': Buffer.from('a') }, /a link in one build and a file/],
    ]
    for (const [a, b, why] of cases) {
      dir = mkdtempSync(join(tmpdir(), 'release-merge-'))
      app(join(dir, 'a'), { 'x/same': Buffer.from('s'), ...a })
      app(join(dir, 'b'), { 'x/same': Buffer.from('s'), ...b })
      expect(() =>
        mergeUniversal(join(dir, 'a'), join(dir, 'b'), join(dir, 'out'), () => undefined),
      ).toThrow(why)
      rmSync(dir, { recursive: true, force: true })
      dir = ''
    }
  })

  it('node-pty in both halves: the prebuilds are copied as they are, spawn-helper keeps its exec bit, a per-arch rebuild is lipo’d', () => {
    dir = mkdtempSync(join(tmpdir(), 'release-merge-'))
    const pty = 'G.app/Contents/Resources/app/node_modules/node-pty'
    const helper = (a: string) => `${pty}/prebuilds/darwin-${a}/spawn-helper`
    const shared = {
      [`${pty}/package.json`]: Buffer.from('{"name":"node-pty"}'),
      [`${pty}/lib/index.js`]: Buffer.from('module.exports = {}'),
      [`${pty}/prebuilds/darwin-arm64/pty.node`]: MACHO,
      [`${pty}/prebuilds/darwin-x64/pty.node`]: MACHO_X64,
      [helper('arm64')]: MACHO,
      [helper('x64')]: MACHO_X64,
    }
    app(join(dir, 'a'), { ...shared, [`${pty}/build/Release/pty.node`]: MACHO })
    app(join(dir, 'b'), { ...shared, [`${pty}/build/Release/pty.node`]: MACHO_X64 })
    for (const half of ['a', 'b'])
      for (const a of ['arm64', 'x64']) chmodSync(join(dir, half, helper(a)), 0o755)
    const lipos: string[] = []
    const out = join(dir, 'out')
    const done = mergeUniversal(join(dir, 'a'), join(dir, 'b'), out, (a, b, dest) => {
      lipos.push(dest)
      writeFileSync(dest, Buffer.concat([readFileSync(a), readFileSync(b)]))
    })
    // The prebuilds (both architectures in each half) are the same bytes: copied, never lipo'd.
    expect(done.joined).toEqual([`${pty}/build/Release/pty.node`])
    expect(lipos).toEqual([join(out, pty, 'build/Release/pty.node')])
    expect(done.oneArch).toEqual([])
    expect(readFileSync(join(out, pty, 'prebuilds/darwin-x64/pty.node'))).toEqual(MACHO_X64)
    expect(readFileSync(join(out, pty, 'prebuilds/darwin-arm64/pty.node'))).toEqual(MACHO)
    for (const a of ['arm64', 'x64'])
      expect(statSync(join(out, helper(a))).mode & 0o777).toBe(0o755)
    expect(readFileSync(join(out, pty, 'lib/index.js'), 'utf8')).toBe('module.exports = {}')
  })

  it('a node-pty file in one half only stops the build', () => {
    dir = mkdtempSync(join(tmpdir(), 'release-merge-'))
    const pty = 'G.app/Contents/Resources/app/node_modules/node-pty'
    app(join(dir, 'a'), {
      [`${pty}/package.json`]: Buffer.from('{}'),
      [`${pty}/prebuilds/darwin-arm64/pty.node`]: MACHO,
    })
    // The x64 half's node-pty has no darwin-arm64 prebuild (a build that copied one arch only).
    app(join(dir, 'b'), { [`${pty}/package.json`]: Buffer.from('{}') })
    mkdirSync(join(dir, 'b', pty, 'prebuilds', 'darwin-arm64'), { recursive: true })
    expect(() =>
      mergeUniversal(join(dir, 'a'), join(dir, 'b'), join(dir, 'out'), () => undefined),
    ).toThrow(/only one architecture has .*darwin-arm64\/pty\.node/)
  })

  it('Mach-O is told by its magic number, thin or universal', () => {
    expect(isMachO(MACHO)).toBe(true)
    expect(isMachO(Buffer.from([0xca, 0xfe, 0xba, 0xbe, 0]))).toBe(true)
    expect(isMachO(Buffer.from('#!/bin/sh'))).toBe(false)
    expect(isMachO(Buffer.from([0xcf]))).toBe(false)
  })
})
