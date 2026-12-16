import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { controlRequestSchema } from '@grover/device-protocol'

// the Messages part's host is
// fixed at build (its Info.plist's `GroverHost`), never from a link, the environment or a setting.
// From this side: no control command can name a host, and nothing on the part's path reads one
// from the environment. The part's own check is Swift `HostPolicyTests`; the plist's value is
// `build/packaging.rules.spec.ts`'s.

describe('the host is fixed at build', () => {
  it('no control request carries a host or a URL', () => {
    for (const option of controlRequestSchema.options) {
      const keys = Object.keys(option.shape)
      expect(keys.filter((k) => /host|url|origin|link/i.test(k))).toEqual([])
    }
    expect(
      controlRequestSchema.safeParse({
        v: 1,
        id: 1,
        cmd: 'pair',
        code: 'K7M2P9QX',
        host: 'evil.example',
      }).success,
    ).toBe(false)
  })

  it('nothing under capabilities/macos/ reads the environment', () => {
    const bad = readdirSync(__dirname)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
      .filter((f) => /process\.env/.test(readFileSync(join(__dirname, f), 'utf8')))
    expect(bad).toEqual([])
  })
})
