import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CHARS, FILE, MAX, SOURCE, problemWith, whatsNewFor } from '../scripts/whats-new.cjs'
import { UPDATE_CHANGES_MAX, UPDATE_CHANGE_CHARS_MAX } from '../src/contracts/update'
import { WHATS_NEW, changesOf } from '../src/main/updates/release-check.rules'

// the plain words a release is published with.
const notes = JSON.parse(readFileSync(SOURCE, 'utf8')) as Record<string, string[]>
const { version } = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')) as {
  version: string
}
const WORKFLOW = [
  join(__dirname, '..', '..', '..', 'oss', 'root', '.github', 'workflows', 'release.yml'),
  join(__dirname, '..', '..', '..', '.github', 'workflows', 'release.yml'),
].find((p) => existsSync(p))

describe('build/release-notes.json', () => {
  it('this version says what it changed (rename "next" when you raise the version)', () => {
    expect(Object.keys(notes)).toContain(version)
  })

  it('lines a person can read: no requirement ids, issue numbers, names, links or markup', () => {
    for (const [v, lines] of Object.entries(notes)) {
      expect(v).toMatch(/^(next|\d+\.\d+\.\d+)$/)
      if (v !== 'next' || lines.length > 0) expect([v, problemWith(lines)]).toEqual([v, null])
      for (const l of lines) {
        expect(l).not.toMatch(/\b[A-Z]{2,5}\d+|#\d|@\w|https?:|[<>`*_]|\bphase \d|\bflag\b/)
        expect(l).toMatch(/[.!]$/)
      }
    }
  })
})

describe('whats-new.json', () => {
  it('the app reads exactly what the script writes', () => {
    expect(FILE).toBe(WHATS_NEW)
    expect([MAX, CHARS]).toEqual([UPDATE_CHANGES_MAX, UPDATE_CHANGE_CHARS_MAX])
    const out = JSON.stringify(whatsNewFor({ '1.1.0': ['Faster.'] }, 'v1.1.0'))
    expect(changesOf(out, '1.1.0')).toEqual(['Faster.'])
  })

  it('a release that says nothing publishes no file; bad lines stop the release', () => {
    expect(whatsNewFor({}, 'v1.1.0')).toBeNull()
    expect(() => whatsNewFor({ '1.1.0': [] }, 'v1.1.0')).toThrow('at least one line')
    expect(() => whatsNewFor({ '1.1.0': ['x'.repeat(201)] }, 'v1.1.0')).toThrow('over 200')
    expect(() => whatsNewFor({}, 'next')).toThrow('not a release tag')
  })

  it('run as the release job runs it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'whats-new-'))
    const script = join(__dirname, '..', 'scripts', 'whats-new.cjs')
    const go = (tag: string) =>
      spawnSync(process.execPath, [script, '--tag', tag, '--out', join(dir, FILE)])
    expect(go('v999.0.0').status).toBe(0)
    expect(existsSync(join(dir, FILE))).toBe(false)
    expect(go(`v${version}`).status).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, FILE), 'utf8'))).toEqual({
      version,
      changes: notes[version],
    })
    rmSync(dir, { recursive: true })
  })

  it('both release jobs write it from the tag’s own checkout, and it is published', () => {
    const yml = readFileSync(WORKFLOW ?? '', 'utf8')
    expect(
      yml.match(/whats-new\.cjs --tag "\$TAG" --out (release|signed)\/whats-new\.json/g),
    ).toHaveLength(2)
    expect(yml).toMatch(/for f in Grover-mac\.dmg Grover-mac\.dmg\.sha256 whats-new\.json; do/)
  })

  it('the app carries this version’s own updater and installer', () => {
    const build = readFileSync(join(__dirname, '..', 'scripts', 'dev-app.cjs'), 'utf8')
    expect(build).toContain('copyUpdater(resources)')
    expect(build).toMatch(/for \(const f of \['update\.sh', 'install\.sh'\]\)/)
  })
})
