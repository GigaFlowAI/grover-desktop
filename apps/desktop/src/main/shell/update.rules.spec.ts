import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  checkUpdateRequired,
  compareVersions,
  parseMinVersion,
  updateRequired,
} from './update.rules'
import { desktopUserAgent } from '../user-agent'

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
      checkUpdateRequired('1.0.0', 'https://o.test', 'Grover-Desktop/1.0.0 (macos)', () => r)
    expect(await run(res(404))).toBe(false)
    expect(await run(res(200, 'not json'))).toBe(false)
    expect(await run(Promise.reject(new Error('offline')))).toBe(false)
    expect(await run(res(200, '{"min":"9.0.0"}'))).toBe(true)
  })
})

describe('the kill-switch check names the desktop', () => {
  it('the min-version request carries the desktop’s user-agent', async () => {
    const asked: { url: string; headers: Record<string, string> }[] = []
    const ua = desktopUserAgent('0.2.1', 'macos')
    await checkUpdateRequired('0.2.1', 'https://o.test', ua, (url, headers) => {
      asked.push({ url, headers })
      return res(404)
    })
    // The shell hands the headers to Electron's net.fetch (index.ts, read as text: Electron-only).
    const shell = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    expect(shell).toMatch(/net\.fetch\(u, \{ headers \}\)/)
    expect(asked).toEqual([
      {
        url: 'https://o.test/desktop/min-version.json',
        headers: { 'user-agent': 'Grover-Desktop/0.2.1 (macos)' },
      },
    ])
  })
})
