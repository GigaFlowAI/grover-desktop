import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// the core runs on a pinned Node, 22.14 or later (node:sqlite
// without a flag, --disable-sigusr1), fetched from nodejs.org and checked against its checksum for
// both architectures, joined with lipo; never the build Mac's own Node.

const pin = JSON.parse(readFileSync(join(__dirname, 'node-pin.json'), 'utf8')) as {
  version: string
  base: string
  'darwin-arm64': { file: string; sha256: string }
  'darwin-x64': { file: string; sha256: string }
}
const sh = readFileSync(join(__dirname, 'messages', 'build.sh'), 'utf8')

describe('the pinned Node', () => {
  it('a 22 release at 22.14 or later, from nodejs.org', () => {
    const [major, minor] = pin.version.split('.').map(Number)
    expect(major).toBe(22)
    expect(minor).toBeGreaterThanOrEqual(14)
    expect(pin.base).toBe(`https://nodejs.org/dist/v${pin.version}`)
  })

  it('both architectures name their tarball and a sha256', () => {
    for (const arch of ['arm64', 'x64'] as const) {
      const p = pin[`darwin-${arch}`]
      expect(p.file).toBe(`node-v${pin.version}-darwin-${arch}.tar.gz`)
      expect(p.sha256).toMatch(/^[0-9a-f]{64}$/)
    }
    expect(pin['darwin-arm64'].sha256).not.toBe(pin['darwin-x64'].sha256)
  })

  it('a signed build is timestamped and must name its team', () => {
    expect(sh).toContain('STAMP="--timestamp"')
    expect(sh).toContain('GROVER_TEAM_ID:?--sign needs GROVER_TEAM_ID')
  })

  it('the build checks each checksum and joins the two with lipo', () => {
    expect(sh).toContain('shasum -a 256 -c -')
    expect(sh).toMatch(/lipo -create -output "\$APP\/Contents\/MacOS\/node"/)
    // The bundled Node is the fetched one, never `which node` or the build Mac's own.
    expect(sh).not.toMatch(/which node|command -v node|\$\(node -p "process\.execPath"\)/)
  })
})
