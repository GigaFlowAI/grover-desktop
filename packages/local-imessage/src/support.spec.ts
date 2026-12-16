import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_EXCLUDED_PATH } from './exclusions'
import { DEFAULT_LEDGER_PATH } from './send'
import { SUPPORT_DIR, supportFolder } from './support'

// the core's folder is the build's, fixed
// at bundle time, so the dev build's core never reads the release build's excluded chats or writes
// its send ledger.
describe('the core keeps its files in its own build’s folder', () => {
  it('no bundle-time folder is the release build’s; the dev one is Grover (Dev)', () => {
    expect(supportFolder(undefined)).toBe('Grover')
    expect(supportFolder('Grover (Dev)')).toBe('Grover (Dev)')
    expect(supportFolder('Grover')).toBe('Grover')
  })

  it('any other folder is refused, never used', () => {
    expect(() => supportFolder('../../Library/Messages')).toThrow(/unknown support folder/)
    expect(() => supportFolder('')).toThrow(/unknown support folder/)
  })

  it('the excluded chats and the send ledger live in that folder', () => {
    const dir = join(homedir(), 'Library', 'Application Support', 'Grover', 'messages')
    expect(SUPPORT_DIR).toBe(dir)
    expect(DEFAULT_EXCLUDED_PATH).toBe(join(dir, 'excluded-chats.json'))
    expect(DEFAULT_LEDGER_PATH).toBe(join(dir, 'send-ledger.db'))
  })

  it('bundle.mjs --dev defines the dev folder, and the plain bundle defines none', () => {
    const src = readFileSync(join(__dirname, '..', 'scripts', 'bundle.mjs'), 'utf8')
    expect(src).toContain("const dev = args[0] === '--dev'")
    expect(src).toContain(
      "...(dev ? { define: { __GROVER_MESSAGES_FOLDER__: JSON.stringify('Grover (Dev)') } } : {})",
    )
  })
})
