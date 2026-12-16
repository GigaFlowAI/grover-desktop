import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createLog, logLine } from './log'

describe('log(code, n?) only', () => {
  it('a line is a code and a count', () => {
    expect(logLine('offline_shown', -106)).toBe('offline_shown -106')
    expect(logLine('shell_ready')).toBe('shell_ready')
  })

  it('a message, URL or token in the code is never written', () => {
    for (const bad of [
      'https://x.test/?token=abc',
      'Page text here',
      'a b',
      '',
      'UPPER',
      'x'.repeat(60),
    ])
      expect(logLine(bad)).toBe('bad_code')
    expect(logLine('ok', 1.5)).toBe('ok')
    expect(logLine('ok', Number.NaN)).toBe('ok')
    // @ts-expect-error a string is not a count
    expect(logLine('ok', 'secret')).toBe('ok')
  })

  it('a failing writer never throws into the shell', () => {
    const log = createLog(() => {
      throw new Error('disk full')
    })
    expect(() => log('x')).not.toThrow()
  })

  it('no other file in shell/ writes a log of its own', () => {
    for (const f of readdirSync(__dirname).filter(
      (n) => n.endsWith('.ts') && !n.endsWith('.spec.ts') && n !== 'log.ts',
    ))
      expect(readFileSync(join(__dirname, f), 'utf8')).not.toMatch(
        /console\.|process\.std(out|err)/,
      )
  })
})
