import { readFileSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_EXCLUDED_PATH } from './exclusions'
import { DEFAULT_LEDGER_PATH } from './send'
import { SUPPORT_DIR } from './support'

// the core's names follow the Messages part. Its
// variables are `GROVER_MESSAGES_*` (tests only: the launcher runs it with an empty environment),
// its files live in `~/Library/Application Support/Grover/messages/`, and nothing in the package
// still says the retired helper's names.
const SRC = __dirname
const ROOT = join(__dirname, '..')
const read = (f: string): string => readFileSync(join(SRC, f), 'utf8')
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : /\.(ts|mjs)$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  )

/** The retired helper's names, spelled apart so this file doesn't say them. */
const RETIRED = new RegExp(
  ['GROVER_' + 'HELPER_', 'Grover' + ' Helper', 'apps/mac' + '-helper'].join('|'),
)

describe('the core is named for the Messages part', () => {
  it('main.ts reads only GROVER_MESSAGES_* variables, through one helper', () => {
    const main = read('main.ts')
    const named = [...main.matchAll(/\bGROVER_[A-Z_]+\b/g)].map((m) => m[0])
    expect(named.length).toBeGreaterThan(0)
    expect(named.filter((n) => !n.startsWith('GROVER_MESSAGES_'))).toEqual([])
    // Every read goes through `env(...)`, typed to the prefix: no stray `process.env` lookup.
    expect(main.match(/process\.env\[/g)).toHaveLength(1)
  })

  it('the support folder is Application Support/Grover/messages', () => {
    expect(SUPPORT_DIR).toBe(
      join(homedir(), 'Library', 'Application Support', 'Grover', 'messages'),
    )
    expect(DEFAULT_EXCLUDED_PATH).toBe(join(SUPPORT_DIR, 'excluded-chats.json'))
    expect(DEFAULT_LEDGER_PATH).toBe(join(SUPPORT_DIR, 'send-ledger.db'))
  })

  it('no file of the package says the retired names', () => {
    const bad = [...files(SRC), ...files(join(ROOT, 'scripts'))].filter(
      (f) => !f.endsWith('main.spec.ts') && RETIRED.test(readFileSync(f, 'utf8')),
    )
    expect(bad).toEqual([])
  })

  it("main.ts guards every call with the launcher's manifest", () => {
    expect(read('main.ts')).toMatch(/handleAnyLine\(reader, sender, line, manifest\)/)
  })
})
