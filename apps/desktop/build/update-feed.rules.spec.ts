import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  FILES,
  feedFor,
  feedUrl,
  latestUrl,
  parseArgs,
  releaseUrl,
} from '../scripts/update-feed.cjs'
import {
  DMG,
  UPDATE_JSON,
  dmgCreateArgs,
  dmgSignArgs,
  gatekeeperDmgArgs,
  gatekeeperNotarized,
  signingConfig,
  updateJson,
} from '../scripts/sign-release.cjs'
import { ZIP } from '../scripts/release-app.cjs'

// the download and the update feed
// on the public repository's GitHub Releases, and the signed disk image. Notarizing the dmg and
// publishing run only on the release runner with the credentials; these check the pure parts and
// the workflow's shape.
const REPO = 'GigaFlowAI/grover-desktop'
const TEAM = 'ABCDE12345'
const SCRIPT = readFileSync(join(__dirname, '..', 'scripts', 'sign-release.cjs'), 'utf8')
const WORKFLOW = (() => {
  const candidates = [
    join(__dirname, '..', '..', '..', 'oss', 'root', '.github', 'workflows', 'release.yml'),
    join(__dirname, '..', '..', '..', '.github', 'workflows', 'release.yml'),
  ]
  const found = candidates.find((p) => existsSync(p))
  if (!found) throw new Error('release.yml not found')
  return readFileSync(found, 'utf8')
})()
function job(name: string): string {
  const lines = WORKFLOW.split('\n')
  const start = lines.indexOf(`  ${name}:`)
  if (start < 0) throw new Error(`no job ${name}`)
  const end = lines.findIndex((l, i) => i > start && /^ {2}[a-z-]+:$/.test(l))
  return lines.slice(start, end < 0 ? undefined : end).join('\n')
}

describe('the download host is the public repository’s GitHub Releases', () => {
  it('stable file names, so releases/latest/download is the Latest release', () => {
    expect(FILES).toEqual({
      zip: 'Grover-mac.zip',
      dmg: 'Grover-mac.dmg',
      feed: 'releases.json',
      installer: 'install.sh',
    })
    expect(ZIP).toBe(FILES.zip)
    expect(DMG).toBe(FILES.dmg)
    expect(latestUrl(REPO, FILES.dmg)).toBe(
      'https://github.com/GigaFlowAI/grover-desktop/releases/latest/download/Grover-mac.dmg',
    )
    expect(releaseUrl(REPO, 'v0.2.0', FILES.zip)).toBe(
      'https://github.com/GigaFlowAI/grover-desktop/releases/download/v0.2.0/Grover-mac.zip',
    )
    expect(() => latestUrl('not a repo', FILES.dmg)).toThrow()
    expect(() => releaseUrl(REPO, 'latest', FILES.zip)).toThrow()
  })

  it('the release notes send people to the dmg and the curl install, never gh', () => {
    const publish = job('publish')
    expect(publish).toContain('Grover-mac.dmg')
    expect(publish).toContain(
      'curl -fsSL https://github.com/${GH_REPO}/releases/latest/download/install.sh | sh',
    )
    expect(publish).not.toMatch(/gh api repos\/.*contents\/install\.sh/)
  })
})

describe('the update feed', () => {
  const date = new Date('2026-12-16T12:00:00Z')

  it('Squirrel.Mac’s JSON form: this version (the CFBundleVersion, no v) and this release’s own zip', () => {
    expect(feedFor({ tag: 'v0.2.0', repo: REPO, date })).toEqual({
      currentRelease: '0.2.0',
      releases: [
        {
          version: '0.2.0',
          updateTo: {
            version: '0.2.0',
            name: 'Grover v0.2.0',
            notes: 'https://github.com/GigaFlowAI/grover-desktop/releases/tag/v0.2.0',
            pub_date: '2026-12-16T12:00:00.000Z',
            url: 'https://github.com/GigaFlowAI/grover-desktop/releases/download/v0.2.0/Grover-mac.zip',
          },
        },
      ],
    })
    expect(feedUrl(REPO)).toBe(
      'https://github.com/GigaFlowAI/grover-desktop/releases/latest/download/releases.json',
    )
    expect(() => feedFor({ tag: '0.2.0', repo: REPO, date })).toThrow(/release tag/)
  })

  it('the command line needs a tag, a repository and a file', () => {
    expect(() => parseArgs([])).toThrow(/--tag/)
    expect(() => parseArgs(['--tag', 'v1.0.0'])).toThrow(/--repo/)
    expect(() => parseArgs(['--tag', 'v1.0.0', '--repo', REPO])).toThrow(/--out/)
    expect(() => parseArgs(['--bogus'])).toThrow(/unknown option/)
    expect(parseArgs(['--tag', 'v1.0.0', '--repo', REPO, '--out', 'f.json'])).toMatchObject({
      tag: 'v1.0.0',
      repo: REPO,
      out: 'f.json',
    })
  })

  it('the sign job seals the feed and the team into the app before anything is signed', () => {
    expect(UPDATE_JSON).toBe('Contents/Resources/update.json')
    expect(JSON.parse(updateJson(feedUrl(REPO), TEAM))).toEqual({ feed: feedUrl(REPO), team: TEAM })
    expect(SCRIPT.indexOf('updateJson(cfg.feed, cfg.team)')).toBeLessThan(
      SCRIPT.indexOf('const plan = signPlan('),
    )
    const sign = job('sign')
    expect(sign).toContain(
      'GROVER_UPDATE_FEED: https://github.com/${{ github.repository }}/releases/latest/download/releases.json',
    )
    expect(sign).toContain(
      'node apps/desktop/scripts/update-feed.cjs --tag "$TAG" --repo "$GITHUB_REPOSITORY" --out signed/releases.json',
    )
  })

  it('a feed that isn’t https never goes into an app; none is fine', () => {
    const env = { GROVER_TEAM_ID: TEAM, GROVER_SIGN_IDENTITY: 'A'.repeat(40) }
    expect(signingConfig(env, false)).toMatchObject({ feed: null })
    expect(signingConfig({ ...env, GROVER_UPDATE_FEED: feedUrl(REPO) }, false)).toMatchObject({
      feed: feedUrl(REPO),
    })
    expect(
      signingConfig({ ...env, GROVER_UPDATE_FEED: 'http://example.com/f.json' }, false).problem,
    ).toMatch(/https/)
  })
})

describe('only signed, notarized builds carry the dmg and the feed', () => {
  it('the publish job requires them from a signed build and drops them from an unsigned one', () => {
    const publish = job('publish')
    expect(publish).toContain('for f in Grover-mac.dmg Grover-mac.dmg.sha256 releases.json; do')
    expect(publish).toContain('The signed build lacks $f: not publishing it.')
    expect(publish).toContain('shasum -a 256 -c Grover-mac.dmg.sha256')
    expect(publish).toContain(
      'rm -f release/Grover-mac.dmg release/Grover-mac.dmg.sha256 release/releases.json',
    )
    // The build job (unsigned) makes neither.
    expect(job('build')).not.toMatch(/Grover-mac\.dmg|releases\.json/)
  })

  it('the feed is uploaded after the zip it names (a second call on a rerun; a draft first on create)', () => {
    const publish = job('publish')
    expect(publish).toContain('gh release upload "$TAG" $files --clobber')
    expect(publish).toContain(
      'if [ -n "$feed" ]; then gh release upload "$TAG" "$feed" --clobber; fi',
    )
    expect(publish.indexOf('gh release upload "$TAG" $files')).toBeLessThan(
      publish.indexOf('gh release upload "$TAG" "$feed"'),
    )
  })

  it('only the highest release tag is Latest and carries the feed (Squirrel would install an older one)', () => {
    const publish = job('publish')
    expect(publish).toContain("grep -E '^v[0-9]+\\.[0-9]+\\.[0-9]+$' | sort -V | tail -n 1")
    expect(publish).toContain('if [ "$highest" = "$TAG" ]; then latest=true; else latest=false; fi')
    expect(publish).toContain('[ "$latest" = true ]; then feed="release/releases.json"')
    expect(publish).toContain('--latest="$latest"')
  })

  it('a signed release is never replaced by an unsigned build', () => {
    expect(job('publish')).toContain('not replacing it with an unsigned build.')
  })
})

describe('the dmg', () => {
  it('the app and a link to /Applications, compressed, made after the app is stapled', () => {
    expect(dmgCreateArgs('/w/dmg', '/out/Grover-mac.dmg')).toEqual([
      'create',
      '-volname',
      'Grover',
      '-srcfolder',
      '/w/dmg',
      '-fs',
      'HFS+',
      '-format',
      'UDZO',
      '-ov',
      '/out/Grover-mac.dmg',
    ])
    expect(SCRIPT).toContain("fs.symlinkSync('/Applications', path.join(folder, 'Applications'))")
    expect(SCRIPT.indexOf("run('xcrun', ['stapler', 'staple', app]")).toBeLessThan(
      SCRIPT.indexOf("run('hdiutil', dmgCreateArgs(folder, dmg)"),
    )
  })

  it('signed by the same identity with a secure timestamp, then notarized, stapled and checked by Gatekeeper', () => {
    expect(dmgSignArgs('/o/Grover-mac.dmg', { identity: 'A'.repeat(40), keychain: '/k' })).toEqual([
      '--force',
      '--timestamp',
      '--keychain',
      '/k',
      '--sign',
      'A'.repeat(40),
      '/o/Grover-mac.dmg',
    ])
    expect(gatekeeperDmgArgs('/o/Grover-mac.dmg')).toEqual([
      '-a',
      '-t',
      'open',
      '--context',
      'context:primary-signature',
      '-vv',
      '/o/Grover-mac.dmg',
    ])
    expect(
      gatekeeperNotarized('/o/Grover-mac.dmg: accepted\nsource=Notarized Developer ID\n'),
    ).toBe(true)
    const dmgPart = SCRIPT.slice(SCRIPT.indexOf("const folder = path.join(work, 'dmg')"))
    for (const step of [
      'dmgSignArgs(dmg, cfg)',
      `if (dmgTeam !== cfg.team)`,
      'notarize(dmg, cfg.notary)',
      "['stapler', 'staple', dmg]",
      'gatekeeperDmgArgs(dmg)',
      'checksumLine(dmgSha, DMG)',
    ])
      expect(dmgPart).toContain(step)
  })
})
