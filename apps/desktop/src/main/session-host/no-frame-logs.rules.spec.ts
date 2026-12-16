import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// the host core's no-frame-logs rule (session-host's
// `no-frame-logs.rules.spec.ts`), extended to LocalHost's folder, read as text. Every byte of a
// session passes through here, so the only log line is an event name with the session's id:
// `this.log('ags_…', { session })`. Three plain forwards are allowed by name: the module hands
// LocalHost's and the sweep's lines to the app's logger, and the sweep logs counts only.

const FILES = readdirSync(__dirname).filter(
  (f) =>
    f.endsWith('.ts') && !f.endsWith('.spec.ts') && !['testing.ts', 'test-entry.ts'].includes(f),
)
const read = (f: string): string => readFileSync(join(__dirname, f), 'utf8')

/** Every call of something named `log`, to the end of its argument list on that line. */
const logCalls = (text: string): string[] =>
  [...text.matchAll(/\b(?:this\.|deps\.|o\.)?log\??\.?\(([^\n]*)/g)].map((m) => m[0])

const ALLOWED = [
  /^this\.log\('ags_[a-z_]+', \{ session: [\w.]+ \}\)$/,
  // module.ts: the app's logger, for LocalHost's and the sweep's lines (above and below).
  /^deps\.log\(event, fields\)$/,
  /^deps\.log\('ags_[a-z_]+'\)$/,
  // session-sweep.ts: counts only.
  /^log\('ags_sweep_[a-z_]+'(, \{ (ended, tries|tries) \})?\)$/,
  // the loggers' own definitions and safe wrappers
  /^this\.o\.log\?\.\(event, fields\)$/,
  /^o\.log\?\.\(event, fields\)$/,
]

describe('LocalHost keeps no session byte', () => {
  it('the folder has the files this rule reads', () => {
    for (const f of ['local-host.ts', 'host-program.ts', 'session-bridge.ts', 'host-link.ts'])
      expect(FILES).toContain(f)
  })

  it.each(FILES)('%s logs only an event name and the session id', (f) => {
    const calls = logCalls(read(f))
      .map((c) => c.replace(/\s+\/\/.*$/, '').trim())
      .map((c) => c.replace(/^(.*?\))(?:\s*$|[\s,;].*$)/, '$1'))
      .filter((c) => !/^log\(event: string/.test(c) && !/^log\??:/.test(c))
    expect(calls.filter((c) => !ALLOWED.some((re) => re.test(c)))).toEqual([])
  })

  it.each(FILES)('%s writes no console, stdout or stderr line', (f) => {
    const text = read(f)
    expect(text).not.toMatch(/\bconsole\./)
    expect(text).not.toMatch(/process\.(stdout|stderr)/)
  })

  it.each(FILES)('%s throws only fixed messages and bare refusal codes', (f) => {
    const text = read(f)
    expect(text).not.toMatch(/new Error\(`/)
    for (const m of text.matchAll(/new Error\(([^)]*)\)/g))
      expect(m[1] ?? '').toMatch(/^'[^'$`]*'$/)
    // host-link.ts passes on the host process's refusal code (`m.code`, typed as the refusal codes),
    // never a message with it.
    for (const m of text.matchAll(/new HostRefused\(([^)]*)\)/g))
      expect(m[1] ?? '').toMatch(/^(?:'[a-z-]+'(, '[^'$`]*')?|m\.code)$/)
  })
})
