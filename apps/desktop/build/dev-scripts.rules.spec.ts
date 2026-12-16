import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FLAVOURS } from './flavour.cjs'

// the two shell scripts the dev build ships with. They run
// on the developer's Mac only, so these checks read them: strict mode, every `rm -rf` guarded
// against an empty variable, and the uninstall names only the dev build's ids.
const SCRIPTS = join(__dirname, '..', 'scripts')
const read = (n: string): string => readFileSync(join(SCRIPTS, n), 'utf8')
const { dev, release } = FLAVOURS

describe.each(['dev-identity.sh', 'dev-uninstall.sh'])('%s', (name) => {
  const text = read(name)
  const code = text
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n')

  it('bash, strict mode (no unset variable, no ignored failure in a pipe)', () => {
    expect(text.startsWith('#!/usr/bin/env bash\n')).toBe(true)
    expect(text).toMatch(/^set -euo pipefail$/m)
  })

  it('every rm -rf names a guarded variable (${X:?}), never a bare path or $X', () => {
    const rms = code.match(/rm -rf[^\n]*/g) ?? []
    expect(rms.length).toBeGreaterThan(0)
    for (const rm of rms) expect(rm).toMatch(/^rm -rf "\$\{[A-Za-z_]+:\?\}"/)
  })

  it('no pipe that ends early (head) under pipefail, which would stop the script silently', () => {
    expect(code).not.toMatch(/\|\s*head\b/)
  })

  it('no ps piped into grep (grep’s own command line would always match)', () => {
    expect(code).not.toMatch(/\bps\b[^\n]*\|\s*grep/)
  })

  it('it never opens the app or reads Messages', () => {
    expect(code).not.toMatch(/\bopen\s+["/-]/)
    expect(code).not.toMatch(/Library\/Messages|chat\.db|AddressBook/)
  })
})

describe('dev-uninstall.sh touches only the dev build', () => {
  const text = read('dev-uninstall.sh')

  it('its ids and names are the dev flavour', () => {
    expect(text).toContain(`APP_NAME="${dev.productName}"`)
    expect(text).toContain(`BUNDLE_ID="${dev.bundleId}"`)
    expect(text).toContain(`MESSAGES_ID="${dev.messagesBundleId}"`)
    expect(text).toContain('Safe Storage')
  })

  it('no release id or name appears in it', () => {
    for (const id of [release.bundleId, release.messagesBundleId])
      expect(text.match(new RegExp(`${id.replace(/\./g, '\\.')}(?!\\.dev)`, 'g')) ?? []).toEqual([])
    expect(text).not.toMatch(/"Grover\.app"|\/Grover\.app|Application Support\/Grover"/)
  })

  it('it waits for the app to quit, and stops if it is still running', () => {
    expect(text).toMatch(/running \|\| break/)
    expect(text).toMatch(/is still running/)
  })

  it('it unregisters the login item, resets the permissions and removes the support folder', () => {
    expect(text).toMatch(/launchctl bootout "gui\/\$\(id -u\)\/\$\{MESSAGES_ID\}"/)
    expect(text).toMatch(/tccutil reset All "\$\{id\}"/)
    expect(text).toContain('Library/Application Support/${APP_NAME}')
  })
})

describe('dev-identity.sh', () => {
  it('it makes the flavour identity once, for code signing only', () => {
    const text = read('dev-identity.sh')
    expect(text).toContain(`NAME="${dev.signingIdentity ?? ''}"`)
    expect(text).toContain('extendedKeyUsage = critical,codeSigning')
    expect(text).toMatch(/already there; nothing to do/)
    expect(text).toMatch(/not trusted yet; trusting it/) // an earlier cancelled run: never a second import
  })
})
