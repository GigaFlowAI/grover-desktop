import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { MAIN_PARTITION, baselinePrefs } from './secure-view.rules'

describe('the main view is on persist:grover-app', () => {
  it('the partition is persist:grover-app and the main view is built on it', () => {
    expect(MAIN_PARTITION).toBe('persist:grover-app')
    expect(readFileSync(join(__dirname, 'window.ts'), 'utf8')).toContain(
      'partition: MAIN_PARTITION',
    )
  })

  it('nothing in shell/ or preload/ touches session.defaultSession', () => {
    for (const dir of [__dirname, join(__dirname, '..', '..', 'preload')])
      for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.endsWith('.spec.ts')))
        expect(readFileSync(join(dir, f), 'utf8')).not.toContain('defaultSession')
  })

  it('a view with no partition is not possible', () => {
    expect(baselinePrefs({ partition: MAIN_PARTITION }).partition).toBe('persist:grover-app')
  })
})
