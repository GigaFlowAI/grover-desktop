import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { userDataFiles } from './browser-files'
import { BROWSER_TABS_FILE } from './browser-store'

// the saved tabs' file on a real disk: only this user
// can read it, and no `.tmp` outlives a write or a delete. Made-up pages only.

describe('browser-tabs.json on disk', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cbt-files-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('is written whole, for this user only (0600), with no .tmp left', () => {
    const files = userDataFiles(dir)
    files.write('{"a":1}')
    expect(files.read()).toBe('{"a":1}')
    expect(statSync(join(dir, BROWSER_TABS_FILE)).mode & 0o777).toBe(0o600)
    expect(readdirSync(dir)).toEqual([BROWSER_TABS_FILE])
  })

  it('a failed rename leaves no .tmp behind', () => {
    mkdirSync(join(dir, BROWSER_TABS_FILE)) // a folder where the file goes: the rename fails
    writeFileSync(join(dir, BROWSER_TABS_FILE, 'x'), '')
    const files = userDataFiles(dir)
    expect(() => files.write('{"a":1}')).toThrow()
    expect(readdirSync(dir)).toEqual([BROWSER_TABS_FILE])
  })

  it('remove deletes the file and any .tmp an earlier run left', () => {
    const files = userDataFiles(dir)
    files.write('{"a":1}')
    writeFileSync(join(dir, `${BROWSER_TABS_FILE}.tmp`), '{"https://bank.example.com/":1}')
    files.remove()
    expect(readdirSync(dir)).toEqual([])
    expect(files.read()).toBeNull()
  })
})
