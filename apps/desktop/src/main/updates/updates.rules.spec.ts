import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MOVE_BUTTONS,
  RESTART_BUTTONS,
  UPDATE_CHECK_MS,
  UPDATE_WORDS,
  choseFirst,
  feedRequest,
  offerMove,
  parseUpdateSettings,
  teamOfSignature,
  updatesDecision,
  type UpdateFacts,
} from './updates.rules'
import { updateJson } from '../../../scripts/sign-release.cjs'
import { desktopUserAgent } from '../user-agent'

// when the app updates itself, and what it asks.
const TEAM = 'ABCDE12345'
const FEED = 'https://github.com/GigaFlowAI/grover-desktop/releases/latest/download/releases.json'
const SIGNED: UpdateFacts = {
  platform: 'macos',
  flavour: 'release',
  packaged: true,
  settings: { feed: FEED, team: TEAM },
  signedTeam: TEAM,
  inApplications: true,
}

describe('updates only for a signed release', () => {
  it('reads exactly what the sign job seals into the app', () => {
    expect(parseUpdateSettings(updateJson(FEED, TEAM))).toEqual({ feed: FEED, team: TEAM })
    for (const bad of [
      null,
      '',
      'not json',
      JSON.stringify({ feed: 'http://example.com/f.json', team: TEAM }),
      JSON.stringify({ feed: FEED, team: 'short' }),
      JSON.stringify({ feed: FEED }),
    ])
      expect(parseUpdateSettings(bad)).toBeNull()
  })

  it('the team is read from the signature; ad hoc and self-signed have none', () => {
    expect(teamOfSignature(`Identifier=ai.trygrover.desktop\nTeamIdentifier=${TEAM}\n`)).toBe(TEAM)
    expect(teamOfSignature('Identifier=ai.trygrover.desktop\nTeamIdentifier=not set\n')).toBeNull()
    expect(teamOfSignature('Signature=adhoc\n')).toBeNull()
  })

  it('a signed release in Applications checks its sealed feed', () => {
    expect(updatesDecision(SIGNED)).toEqual({ on: true, feed: FEED })
  })

  it.each([
    ['not_mac', { platform: 'windows' as const }],
    ['dev_build', { flavour: 'dev' as const }],
    ['not_packaged', { packaged: false }],
    ['no_feed', { settings: null }],
    ['not_signed', { signedTeam: null }],
    ['other_team', { signedTeam: 'ZZZZZ99999' }],
    ['not_in_applications', { inApplications: false }],
  ])('off (%s): never updates', (why, change) => {
    expect(updatesDecision({ ...SIGNED, ...change })).toEqual({ on: false, why })
  })

  it('checks at launch and every 6 hours', () => {
    expect(UPDATE_CHECK_MS).toBe(6 * 60 * 60 * 1000)
  })
})

describe('asks before restarting', () => {
  it('Restart Now is the first button; anything else is Later', () => {
    expect(RESTART_BUTTONS).toEqual(['Restart Now', 'Later'])
    expect(choseFirst(0)).toBe(true)
    expect(choseFirst(1)).toBe(false)
    expect(choseFirst(-1)).toBe(false)
    expect(UPDATE_WORDS.restartMessage('Grover v0.2.0')).toBe(
      'Grover v0.2.0 is downloaded. Restart Grover to update?',
    )
    expect(UPDATE_WORDS.restartDetail).toContain('Later')
  })

  it('a signed release outside Applications offers once to move there', () => {
    const outside = { ...SIGNED, inApplications: false }
    expect(offerMove(outside, false)).toBe(true)
    expect(offerMove(outside, true)).toBe(false)
    expect(offerMove(SIGNED, false)).toBe(false)
    // Never for a build that couldn't update anyway.
    expect(offerMove({ ...outside, settings: null }, false)).toBe(false)
    expect(offerMove({ ...outside, flavour: 'dev' }, false)).toBe(false)
    expect(MOVE_BUTTONS).toEqual(['Move to Applications', 'Not Now'])
  })
})

describe('the update check names the desktop', () => {
  it('Squirrel asks for the feed with the desktop’s user-agent', () => {
    const ua = desktopUserAgent('0.2.1', 'macos')
    expect(feedRequest(FEED, ua)).toEqual({
      url: FEED,
      serverType: 'json',
      headers: { 'user-agent': 'Grover-Desktop/0.2.1 (macos)' },
    })
    // updates.ts (Electron-only, read as text) points Squirrel at exactly this request.
    const updates = readFileSync(join(__dirname, 'updates.ts'), 'utf8')
    expect(updates).toMatch(/setFeedURL\(feedRequest\(decision\.feed, deps\.identity\)\)/)
  })
})
