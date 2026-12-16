import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// the API's view-sessions rule (its `no-frame-logs.rules.spec.ts`) extended to the
// host core, read as text. Every byte of a session passes through the core, so it
// makes no log call, writes no console or stdio line and no file, and a refusal it throws carries
// a code, never the bytes, a size or anything else it was handed. The SessionHost@1 kit checks the
// same at run time (`core.kit.spec.ts`).

/** The engine and its pure parts, read as one text. */
const CORE = ['core.ts', 'core-parts.ts', 'core-screen.ts', 'core-gate.ts']
  .map((f) => readFileSync(join(__dirname, f), 'utf8'))
  .join('\n')

/** Every logger call's text, to its closing parenthesis (the view-sessions rule's pattern). */
const logCalls = (text: string): string[] =>
  [
    ...text.matchAll(
      /(?:this\.log|logger|console)\.(?:log|warn|error|info|debug|verbose)\(([\s\S]*?)\)\n/g,
    ),
  ].map((m) => m[1] ?? '')

describe('the host core keeps no session byte', () => {
  it('the core makes no log call and writes no console, stdio or stderr line', () => {
    expect(logCalls(CORE)).toEqual([])
    expect(CORE).not.toMatch(/\bconsole\./)
    expect(CORE).not.toMatch(/new Logger\(|Logger\.(log|warn|error)/)
    expect(CORE).not.toMatch(/process\.(stdout|stderr)/)
  })

  it('the core writes no file and sends nothing anywhere but its tabs and its PTY', () => {
    expect(CORE).not.toMatch(/node:fs|['"]fs['"]|writeFile|appendFile|createWriteStream/)
    expect(CORE).not.toMatch(/node:(net|http|https|dgram|child_process)|fetch\(/)
  })

  it('a refusal carries only its code, and any other error a fixed message', () => {
    const refusals = [...CORE.matchAll(/new HostRefused\(([^)]*)\)/g)].map((m) => m[1] ?? '')
    expect(refusals.length).toBeGreaterThan(0)
    for (const args of refusals) expect(args).toMatch(/^'[a-z-]+'$/)
    for (const m of CORE.matchAll(/new Error\(([^)]*)\)/g))
      expect(m[1] ?? '').toMatch(/^'[^'$`]*'$/)
    expect(CORE).not.toMatch(/new Error\(`/)
  })
})
