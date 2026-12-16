import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { currentPlatform, nodePlatformName, platformOf } from './platform'

// one platform check. `src/platform.ts` is
// the only file that reads `process.platform` or `os.platform()`; the three reads that were in the
// shell, the device module and the preload ask it now.
const SRC = __dirname
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : /\.(ts|cts|mts)$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  )
const READS =
  /\bprocess\.platform\b|\b(?:os|node:os)\.platform\s*\(|\bplatform\s*\(\s*\)|import\s*\{[^}]*\bplatform\b[^}]*\}\s*from\s*['"](?:node:)?os['"]/

describe('the one platform check', () => {
  it('no file under src/ but platform.ts reads the OS platform', () => {
    const readers = files(SRC)
      .filter((f) => !f.endsWith('.spec.ts'))
      .filter((f) => READS.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f))
    expect(readers).toEqual(['platform.ts'])
  })

  it('the three former readers now ask platform.ts', () => {
    for (const f of ['main/shell/index.ts', 'main/device/module.ts', 'preload/index.ts'])
      expect([f, readFileSync(join(SRC, f), 'utf8')]).toEqual([
        f,
        expect.stringContaining('currentPlatform()'),
      ])
  })

  it("the OS's names map to the protocol's macos, windows and linux, and nothing else", () => {
    expect(platformOf('darwin')).toBe('macos')
    expect(platformOf('win32')).toBe('windows')
    expect(platformOf('linux')).toBe('linux')
    expect(platformOf('freebsd')).toBeNull()
    expect(['macos', 'windows', 'linux']).toContain(currentPlatform())
    expect(nodePlatformName('macos')).toBe('darwin')
    expect(nodePlatformName('windows')).toBe('win32')
    expect(nodePlatformName('linux')).toBe('linux')
  })
})
