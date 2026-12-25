import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  RELEASES,
  RELEASE_CHECK_GAP_MS,
  RELEASE_CHECK_MS,
  canInstall,
  changesOf,
  failedSwap,
  isNewer,
  lookNow,
  notesAnswered,
  notesRetryMs,
  scriptLine,
  shownStep,
  versionInName,
  versionOfLatest,
} from './release-check.rules'
import type { UpdateFacts } from './updates.rules'
import { feedFor } from '../../../scripts/update-feed.cjs'

// the pure parts of the update check.
const LOCAL: UpdateFacts = {
  platform: 'macos',
  flavour: 'release',
  packaged: true,
  settings: null,
  signedTeam: null,
  inApplications: true,
}
const APP = '/Applications/Grover.app'

describe('which release is offered', () => {
  it('the version is read from where the public repository says Latest is, and nowhere else', () => {
    expect(RELEASES).toBe('https://github.com/GigaFlowAI/grover-desktop/releases')
    expect(versionOfLatest(`${RELEASES}/tag/v0.2.5`, RELEASES)).toBe('0.2.5')
    for (const bad of [
      null,
      '',
      RELEASES,
      `${RELEASES}/tag/0.2.5`,
      `${RELEASES}/tag/v0.2.5-beta`,
      `${RELEASES}/tag/v0.2.5/../v9.9.9`,
      `${RELEASES}/tag/v0.2.5;id`,
      'https://github.com/someone/grover-desktop/releases/tag/v9.9.9',
      'http://github.com/GigaFlowAI/grover-desktop/releases/tag/v9.9.9',
      'https://github.com/login',
    ])
      expect(versionOfLatest(bad, RELEASES)).toBeNull()
  })

  it('strictly newer only: never the same version, never an older one', () => {
    expect(isNewer('0.2.5', '0.2.4')).toBe(true)
    expect(isNewer('0.10.0', '0.9.9')).toBe(true)
    expect(isNewer('0.2.4', '0.2.4')).toBe(false)
    expect(isNewer('0.2.3', '0.2.4')).toBe(false)
    expect(isNewer(null, '0.2.4')).toBe(false)
    expect(isNewer('0.2', '0.1.0')).toBe(false)
  })

  it('every 5 minutes, and on focus at most once a minute', () => {
    expect(RELEASE_CHECK_MS).toBe(300_000)
    expect(lookNow(null, 0)).toBe(true)
    expect(lookNow(1000, 1000 + RELEASE_CHECK_GAP_MS - 1)).toBe(false)
    expect(lookNow(1000, 1000 + RELEASE_CHECK_GAP_MS)).toBe(true)
    expect(lookNow(1000, 0)).toBe(true) // the clock went back
  })

  it('only the packaged Mac release in Applications, that Apple did not sign', () => {
    expect(canInstall(LOCAL, APP)).toBe(true)
    expect(canInstall(LOCAL, '/Users/avery/Applications/Grover.app')).toBe(true)
    for (const change of [
      { platform: 'linux' as const },
      { flavour: 'dev' as const },
      { packaged: false },
      { inApplications: false },
      { signedTeam: 'ABCDE12345' },
      { settings: { feed: 'https://x.test/f', team: 'ABCDE12345' } },
    ])
      expect(canInstall({ ...LOCAL, ...change }, APP)).toBe(false)
    expect(canInstall(LOCAL, '/Applications/Grover 2.app')).toBe(false)
  })
})

describe('what a release changed', () => {
  const file = (o: unknown): string => JSON.stringify(o)

  it('that version’s lines, as plain text; anything else is no lines', () => {
    expect(changesOf(file({ version: '1.1.0', changes: ['Faster.'] }), '1.1.0')).toEqual([
      'Faster.',
    ])
    expect(changesOf(file({ version: '1.1.0', changes: ['A\u202eb\u0007 c'] }), '1.1.0')).toEqual([
      'A b  c',
    ])
    for (const bad of [
      null,
      '',
      '<html>',
      file({ version: '1.0.0', changes: ['Old.'] }),
      file({ version: '1.1.0' }),
      file({ version: '1.1.0', changes: ['x'.repeat(201)] }),
      file({ version: '1.1.0', changes: Array.from({ length: 13 }, () => 'x') }),
      file({ version: '1.1.0', changes: [{ html: 'x' }] }),
    ])
      expect(changesOf(bad, '1.1.0')).toEqual([])
  })

  it('a release with no notes has answered; a failed request has not, and is made again ever less often', () => {
    expect([200, 404].map(notesAnswered)).toEqual([true, true])
    for (const failed of [0, 302, 403, 408, 429, 500, 502, 503])
      expect(notesAnswered(failed)).toBe(false)
    expect([1, 2, 3, 4, 50].map(notesRetryMs)).toEqual([5_000, 15_000, 60_000, 300_000, 300_000])
  })

  it('a Squirrel release’s version is in the name the feed gives it', () => {
    const feed = feedFor({
      tag: 'v1.2.3',
      repo: 'GigaFlowAI/grover-desktop',
      date: new Date(0),
    })
    expect(versionInName(feed.releases[0]?.updateTo.name ?? '')).toBe('1.2.3')
    expect(versionInName('Grover')).toBeNull()
  })
})

describe('what the updater script says', () => {
  it('its lines, and nothing it never prints', () => {
    expect(scriptLine('step download')).toEqual({ kind: 'step', name: 'download' })
    expect(scriptLine('ready same')).toEqual({ kind: 'ready', newSigner: false })
    expect(scriptLine('ready new')).toEqual({ kind: 'ready', newSigner: true })
    expect(scriptLine('failed checksum')).toEqual({ kind: 'failed', why: 'checksum' })
    expect(scriptLine('failed constructor')).toEqual({ kind: 'failed', why: 'other' })
    for (const other of ['', 'ready', 'ready maybe', 'step a b', 'grover: hi'])
      expect(scriptLine(other)).toBeNull()
  })

  it('every step update.sh and install.sh name is one the app can explain', () => {
    const scripts = ['update.sh', 'install.sh']
      .map((f) => readFileSync(join(__dirname, '../../../scripts', f), 'utf8'))
      .join('\n')
    const steps = [...scripts.matchAll(/^\s*step ([a-z]+)$/gm)].map((m) => m[1] ?? '')
    expect(new Set(steps).size).toBeGreaterThan(9)
    for (const s of steps) expect(scriptLine(`failed ${s}`)).toEqual({ kind: 'failed', why: s })
    expect(shownStep('download')).toBe('downloading')
    expect(shownStep('signing')).toBe('signing')
    expect(shownStep('copy')).toBe('checking')
  })

  it('the last swap’s failure, or nothing', () => {
    expect(failedSwap('failed open 1.1.0\n')).toEqual({ why: 'open', version: '1.1.0' })
    for (const none of [null, '', 'ok 1.1.0\n', 'failed open', 'failed open 1.1.0 <b>'])
      expect(failedSwap(none)).toBeNull()
  })
})
