import {
  checkUpdateRequired,
  compareVersions,
  parseMinVersion,
  updateRequired,
} from './update.rules'

const res = (status: number, body = '') =>
  Promise.resolve({ status, text: () => Promise.resolve(body) })

describe('min-version file', () => {
  it('parses a minimum; anything else is none', () => {
    expect(parseMinVersion('{"min":"1.2.0"}')).toBe('1.2.0')
    expect(parseMinVersion('{"min":"1.2.0","note":"x"}')).toBe('1.2.0')
    for (const bad of ['', '<html>', '{}', '{"min":"1.2"}', '{"min":3}'])
      expect(parseMinVersion(bad)).toBeNull()
  })

  it('below the minimum requires an update; equal or above does not', () => {
    expect(compareVersions('1.2.0', '1.10.0')).toBe(-1)
    expect(updateRequired('1.2.0', '1.10.0')).toBe(true)
    expect(updateRequired('1.10.0', '1.10.0')).toBe(false)
    expect(updateRequired('2.0.0', '1.10.0')).toBe(false)
  })

  it('an absent file, an error or a bad body changes nothing', async () => {
    const run = (r: Promise<{ status: number; text(): Promise<string> }>) =>
      checkUpdateRequired('1.0.0', 'https://o.test', () => r)
    expect(await run(res(404))).toBe(false)
    expect(await run(res(200, 'not json'))).toBe(false)
    expect(await run(Promise.reject(new Error('offline')))).toBe(false)
    expect(await run(res(200, '{"min":"9.0.0"}'))).toBe(true)
  })
})
