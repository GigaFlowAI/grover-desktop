import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FLAVOURS } from './flavour.cjs'
import { ZIP } from '../scripts/release-app.cjs'

// the command-line installer, scripts/install.sh.
// It runs on a person's Mac (`curl … | sh`), so these checks read it and run its pure functions
// under a plain POSIX sh (`GROVER_INSTALL_LIB=1` defines them and runs nothing). The download,
// the signing and the install themselves are a Mac check (status/phases/020.md).
const SCRIPT = join(__dirname, '..', 'scripts', 'install.sh')
const text = readFileSync(SCRIPT, 'utf8')
const { release, dev } = FLAVOURS

/** The script without comments and without its heredocs' bodies (the words it prints). */
const code = (() => {
  const out: string[] = []
  let doc: string | null = null
  for (const line of text.split('\n')) {
    if (doc) {
      if (line === doc) doc = null
      continue
    }
    if (/^\s*#/.test(line)) continue
    const m = /<<-?\s*'?([A-Z]+)'?/.exec(line)
    if (m?.[1]) doc = m[1]
    out.push(line)
  }
  return out.join('\n')
})()

/** Runs `body` in a POSIX sh with the script's functions defined; stdout, stderr and status. */
function sh(body: string, env: Record<string, string> = {}) {
  const r = spawnSync('sh', ['-c', `. "${SCRIPT}"\n${body}`], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: '/home/someone', GROVER_INSTALL_LIB: '1', ...env },
  })
  return { out: r.stdout.trim(), err: r.stderr.trim(), status: r.status }
}

describe('install.sh is a plain POSIX sh script that runs nothing until it is whole', () => {
  it('#!/bin/sh, strict mode, and it parses under a plain sh', () => {
    expect(text.startsWith('#!/bin/sh\n')).toBe(true)
    expect(text).toMatch(/^set -eu$/m)
    expect(spawnSync('sh', ['-n', SCRIPT]).status).toBe(0)
    // No bash-only syntax: arrays, [[ ]], pipefail, `function`.
    expect(code).not.toMatch(/\[\[|pipefail|^\s*function\s|\w+=\(/m)
  })

  it('the last line is the only one that runs anything, so a download cut short does nothing', () => {
    const lines = text.trimEnd().split('\n')
    expect(lines[lines.length - 1]).toBe('[ -n "${GROVER_INSTALL_LIB:-}" ] || main "$@"')
    expect(sh('echo defined').out).toBe('defined')
  })

  it('the release ids, the platform app and the release zip the workflow publishes', () => {
    expect(text).toContain(`BUNDLE_ID="${release.bundleId}"`)
    expect(text).toContain(`PART_ID="${release.messagesBundleId}"`)
    expect(text).toContain(`APP_NAME="${release.productName}"`)
    expect(text).toContain(`ZIP="${ZIP}"`)
    expect(text).not.toContain(dev.bundleId)
  })
})

describe('the command line', () => {
  it('install by default into /Applications; --dir, --version, --uninstall, --dry-run', () => {
    expect(sh('parse_args; echo "$MODE|$DIR|$VERSION|$DRY_RUN"').out).toBe(
      'install|/Applications||',
    )
    expect(sh('parse_args --dir /tmp/x/ --version v1.2.3; echo "$MODE|$DIR|$VERSION"').out).toBe(
      'install|/tmp/x|v1.2.3',
    )
    expect(sh('parse_args --uninstall --dry-run; echo "$MODE|$DRY_RUN"').out).toBe('uninstall|1')
    expect(sh('parse_args --help; echo "$MODE"').out).toBe('help')
  })

  it('a typo, a relative folder, / or a version that is not a tag is refused', () => {
    for (const args of [
      '--bogus',
      '--dir',
      '--dir rel/x',
      '--dir /',
      '--version 1.2',
      '--version v1.0.0/../../other/repo/releases/download/v1.0.0',
      '--dry-run',
    ]) {
      const r = sh(`parse_args ${args}; echo ran`)
      expect(r.status).not.toBe(0)
      expect(r.out).toBe('')
      expect(r.err).toMatch(/^grover: /)
    }
  })

  it('the latest release or a given one, named for the person', () => {
    expect(sh('parse_args; release_label').out).toBe('the latest release')
    expect(sh('parse_args --version v0.1.0; release_label').out).toBe('v0.1.0')
  })

  it('the repository is public: the release comes with curl from GitHub, the Latest one or --version’s, never through gh', () => {
    const body = code.slice(code.indexOf('release_base() {'), code.indexOf('bundle_id_of() {'))
    expect(body).not.toMatch(/^\s*gh /m)
    expect(code).not.toMatch(/gh (auth|release|api)/)
    expect(sh('parse_args; release_base').out).toBe(
      'https://github.com/GigaFlowAI/grover-desktop/releases/latest/download',
    )
    expect(sh('parse_args --version v0.2.0; release_base').out).toBe(
      'https://github.com/GigaFlowAI/grover-desktop/releases/download/v0.2.0',
    )
    // Piped into sh, the script is sh's stdin: curl must not read it.
    for (const line of body.split('\n').filter((l) => /^\s*curl /.test(l)))
      expect(body.slice(body.indexOf(line)).split('||')[0]).toContain('</dev/null')
  })

  it('(tests) GROVER_INSTALL_BASE is read with curl, trailing slash or not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'grover-dl-'))
    try {
      mkdirSync(join(dir, 'r'))
      writeFileSync(join(dir, 'r', 'Grover-mac.zip'), 'zip')
      writeFileSync(join(dir, 'r', 'Grover-mac.zip.sha256'), 'sum')
      mkdirSync(join(dir, 'w'))
      const r = sh(
        `WORK="${dir}/w"; download_release; cat "$WORK/Grover-mac.zip" "$WORK/Grover-mac.zip.sha256"`,
        {
          GROVER_INSTALL_BASE: `file://${dir}/r/`,
        },
      )
      expect(r.status).toBe(0)
      expect(r.out.endsWith('zipsum')).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the install command is curl for the Latest release’s install.sh, piped into sh', () => {
    expect(code).toContain(
      'INSTALL_CMD="curl -fsSL https://github.com/${REPO}/releases/latest/download/install.sh | sh"',
    )
    expect(text).toContain('Uninstall: ${INSTALL_CMD} -s -- --uninstall')
  })
})

describe('the checksum', () => {
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  it('the .sha256 file must be one line naming exactly the zip', () => {
    dir = mkdtempSync(join(tmpdir(), 'install-sha-'))
    const f = join(dir, 'x.sha256')
    const ok = (content: string) => {
      writeFileSync(f, content)
      return sh(`checksum_file_ok "${f}" && echo yes || echo no`).out
    }
    const sha = 'a'.repeat(64)
    expect(ok(`${sha}  ${ZIP}\n`)).toBe('yes')
    expect(ok(`${sha}  other.zip\n`)).toBe('no')
    expect(ok(`${sha}  ${ZIP}\n${sha}  ${ZIP}\n`)).toBe('no')
    expect(ok(`${'g'.repeat(64)}  ${ZIP}\n`)).toBe('no')
    expect(ok(`${sha} ${ZIP}\n`)).toBe('no')
  })

  it('the download is checked with shasum before it is unpacked, and a mismatch installs nothing', () => {
    const at = (s: string) => code.indexOf(s)
    expect(at('shasum -a 256 -c')).toBeGreaterThan(-1)
    expect(at('shasum -a 256 -c')).toBeLessThan(at('ditto -x -k'))
    expect(code).toMatch(/shasum -a 256 -c "\$\{ZIP\}\.sha256"[^\n]*\)\s*\|\|\s*\n\s*fail /)
  })
})

describe('the local identity, the pin and the signature', () => {
  it('the identity is found by its exact name in security’s listing, by hash', () => {
    const listing = [
      '  1) AEA43A9916F87093020E937D13050E573F3F9A66 "Grover Local Two"',
      '  2) 0123456789ABCDEF0123456789ABCDEF01234567 "Grover Local"',
      '  3) FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF "Grover Dev" (CSSMERR_TP_NOT_TRUSTED)',
      '     3 identities found',
    ].join('\n')
    const find = (name: string) =>
      sh(`printf '%s\\n' '${listing.replace(/'/g, `'"'"'`)}' | identity_hash_in "${name}"`).out
    expect(find('Grover Local')).toBe('0123456789ABCDEF0123456789ABCDEF01234567')
    expect(find('Grover Dev')).toBe('F'.repeat(40))
    expect(find('Grover')).toBe('')
    // Its name is its own: never the dev build's "Grover Dev".
    expect(text).toContain('IDENTITY="${GROVER_INSTALL_IDENTITY:-Grover Local}"')
  })

  it('made once, as dev-identity.sh makes "Grover Dev": self-signed, code signing only, trusted once', () => {
    expect(text).toContain('extendedKeyUsage = critical,codeSigning')
    expect(code).toContain('-T /usr/bin/codesign')
    expect(code).toMatch(/add-trusted-cert -r trustRoot -p codeSign/)
    // Found first: an update never makes a second one (and so keeps the grants).
    expect(code.indexOf('HASH="$(find_identity)"')).toBeLessThan(code.indexOf('openssl req'))
    // Its private key never outlives the run in a file.
    expect(code).toMatch(/rm -f "\$\{WORK:\?\}\/key\.pem"/)
  })

  it('the pin is the requirement the texts part builds and the app must meet', () => {
    expect(sh(`pinned_requirement "${release.bundleId}" ABC`).out).toBe(
      `identifier "${release.bundleId}" and certificate leaf = H"ABC"`,
    )
    // The Swift part reads the same key and builds the same requirement (Control.swift).
    const swift = readFileSync(
      join(__dirname, '..', 'native', 'messages', 'Sources', 'MessagesKit', 'Control.swift'),
      'utf8',
    )
    expect(swift).toContain('#"identifier "\\#(releaseApp)" and certificate leaf = H"\\#(hash)""#')
    const part = readFileSync(
      join(__dirname, '..', 'native', 'messages', 'Sources', 'Grover', 'Part.swift'),
      'utf8',
    )
    expect(part).toContain('localCertHash: Self.info("GroverCertHash")')
    expect(code).toContain('plutil -replace GroverCertHash -string "$HASH"')
  })

  it('pinned, then signed inside out: everything, node, the launcher, the part, the addon, the app', () => {
    const order = [
      'plutil -replace GroverCertHash',
      'sign --deep "$app"',
      'sign --options runtime --entitlements "${WORK}/node.entitlements" "${part}/Contents/MacOS/node"',
      'sign --options runtime --entitlements "${WORK}/launcher.entitlements" "${part}/Contents/MacOS/${APP_NAME}"',
      'sign --options runtime --entitlements "${WORK}/launcher.entitlements" "$part"',
      'sign "${app}/Contents/Resources/listener-check.node"',
      'sign "$app"\n',
      'codesign --verify --deep --strict "$app"',
      'codesign --verify -R="$(pinned_requirement "$BUNDLE_ID" "$HASH")" "$app"',
      'codesign --verify --strict -R="$(pinned_requirement "$PART_ID" "$HASH")" "$part"',
    ]
    const at = order.map((s) => code.indexOf(s))
    expect(at.every((i) => i > -1)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    // The part's entitlements come from its own build's signature, read before anything is signed.
    expect(code.indexOf('codesign -d --entitlements - --xml')).toBeLessThan(at[1]!)
    // By hash, so a second certificate of the same name can't make it ambiguous.
    expect(code).toMatch(/codesign --force --timestamp=none --sign "\$HASH"/)
  })
})

describe('install and update in place', () => {
  it('a running Grover is never replaced, nor another app of the same name', () => {
    const at = (s: string) => code.indexOf(s)
    // install_app checks the folder, then whether Grover runs, and only then swaps the app in.
    const install = code.slice(at('install_app() {'), at('migration_steps() {'))
    const swap = install.indexOf('swap_in "$dest" "$stage" "$old"')
    expect(install.indexOf('check_dest')).toBeGreaterThan(-1)
    expect(install.indexOf('check_dest')).toBeLessThan(swap)
    expect(install.indexOf('Grover is running. Quit it')).toBeGreaterThan(-1)
    expect(install.indexOf('Grover is running. Quit it')).toBeLessThan(swap)
    const check = code.slice(at('check_dest() {'), at('swap_in() {'))
    expect(check).toContain('is another app, not Grover; nothing was changed')
  })

  it('"is Grover running" reads the process list first, never ps piped into grep (grep would match itself)', () => {
    expect(code).not.toMatch(/\bps\b[^\n]*\|\s*grep/)
    expect(sh('app_running /nowhere/Grover.app && echo yes || echo no').out).toBe('no')
  })

  it('an update restarts the texts part from the new copy; the same certificate keeps its grants', () => {
    expect(code).toMatch(/launchctl kickstart -k "gui\/\$\(id -u\)\/\$\{PART_ID\}"/)
  })

  it('no sudo, never opens the app, never reads Messages, Contacts or the Apple ID', () => {
    expect(code).not.toMatch(/\bsudo\b/)
    expect(code).not.toMatch(/(^|[\s;(])open\s/m)
    expect(code).not.toMatch(/Library\/Messages|chat\.db|AddressBook|MobileMeAccounts/)
  })

  it('every rm -rf names a guarded variable (${X:?})', () => {
    const rms = code.match(/rm -rf[^\n]*/g) ?? []
    expect(rms.length).toBeGreaterThan(0)
    for (const rm of rms) expect(rm).toMatch(/rm -rf "\$\{[A-Za-z_]+:\?\}/)
  })

  it('the next steps: open, sign in, connect this Mac, turn on texts, Full Disk Access to the app itself', () => {
    const steps = sh('next_steps /Applications/Grover.app ""').out
    for (const s of [
      'open "/Applications/Grover.app"',
      'Sign in to Grover',
      'Connect this Mac',
      'Turn on texts',
      'Full Disk Access',
      'turn on "Grover" (this app)',
      'If macOS asks, click Quit & Reopen.',
      'run the same command again',
      '--uninstall',
    ])
      expect(steps).toContain(s)
    // The main app holds the grant (macOS credits the part's access to it), never the nested part.
    expect(steps).not.toContain('LoginItems')
    expect(sh('next_steps /x/Grover.app 1').out).toContain('updated and ready')
  })
})

describe('--uninstall', () => {
  it('it names only the release ids and folders, as dev-uninstall.sh does for the dev build', () => {
    const body = code.slice(code.indexOf('uninstall_app() {'), code.indexOf('usage() {'))
    expect(body).toContain('launchctl bootout "gui/$(id -u)/${PART_ID}"')
    expect(body).toContain('tccutil reset All "$id"')
    expect(body).toContain('"${APP_NAME} Safe Storage" "$PART_ID"')
    expect(body).toContain('security delete-identity -Z "$HASH" -t')
    // Trusted or not: an untrusted identity (a cancelled trust step) is removed too.
    expect(body).toContain('security find-identity -p codesigning "$(keychain)"')
    expect(body).not.toContain('find_identity')
    expect(body).not.toMatch(/Grover \(Dev\)|\.dev\b/)
    // Only a Grover is removed.
    expect(body.indexOf('is another app, not Grover; left alone')).toBeLessThan(
      body.indexOf('act rm -rf "${dest:?}"'),
    )
  })

  it('--dry-run says each removal and does none', () => {
    const r = sh('DRY_RUN=1; act rm -rf /nowhere; act_quiet tccutil reset All x; echo after')
    expect(r.out).toBe(
      'grover: would run: rm -rf /nowhere\ngrover: would run: tccutil reset All x\nafter',
    )
  })
})

describe('an Apple-signed release is checked, never signed on the Mac', () => {
  const TEAM = 'ABCDE12345'

  it('the team is read from codesign -dv; "not set" (ad hoc, "Grover Local") is none', () => {
    const team = (display: string) => sh(`printf '%s\\n' '${display}' | team_in`).out
    expect(team(`Identifier=ai.trygrover.desktop\nTeamIdentifier=${TEAM}`)).toBe(TEAM)
    expect(team('Identifier=ai.trygrover.desktop\nTeamIdentifier=not set')).toBe('')
    expect(sh(`is_team ${TEAM} && echo y || echo n`).out).toBe('y')
    expect(sh('is_team TEAMID && echo y || echo n').out).toBe('n')
    expect(sh('is_team abcde12345 && echo y || echo n').out).toBe('n')
  })

  it('both bundles must meet the team requirement the texts part itself checks', () => {
    expect(sh(`team_requirement "${release.bundleId}" ${TEAM}`).out).toBe(
      `anchor apple generic and identifier "${release.bundleId}" and certificate leaf[subject.OU] = "${TEAM}"`,
    )
    const body = code.slice(code.indexOf('verify_signed() {'), code.indexOf('stop_old_part() {'))
    expect(body).toContain('codesign --verify --deep --strict "$app"')
    expect(body).toContain('-R="$(team_requirement "$BUNDLE_ID" "$team")" "$app"')
    expect(body).toContain('-R="$(team_requirement "$PART_ID" "$team")" "$part"')
    expect(body).toContain('spctl -a -vv -t exec "$app"')
  })

  it('Gatekeeper must say accepted and notarized Developer ID', () => {
    const ok = (out: string) =>
      sh(`printf '%s\\n' '${out}' | notarized_verdict && echo y || echo n`).out
    expect(ok('/x/Grover.app: accepted\nsource=Notarized Developer ID')).toBe('y')
    expect(ok('/x/Grover.app: accepted\nsource=Developer ID')).toBe('n')
    expect(ok('/x/Grover.app: rejected\nsource=Notarized Developer ID')).toBe('n')
    expect(ok('/x/Grover.app: accepted\noverride=security disabled')).toBe('n')
  })

  it('signed when the app has a team and its part is pinned to it; no identity, no signing', () => {
    const at = (s: string) => code.indexOf(s)
    const install = code.slice(at('prepare_app() {'), at('check_dest() {'))
    // The signed branch verifies; only the other branch makes the identity and signs.
    expect(install).toMatch(
      /signed:\*\)\n\s*step contents\n\s*verify_signed "\$app" "\$\{kind#signed:\}"\n\s*;;/,
    )
    expect(install.indexOf('verify_signed')).toBeLessThan(install.indexOf('ensure_identity'))
    const signer = code.slice(at('signer_of() {'), at('installed_kind'))
    expect(signer).toContain('plutil -extract GroverTeamID raw')
    expect(signer).toContain('[ "$pinned" = "$team" ]')
  })

  it('an Apple-signed install is never replaced by an unsigned build or another team', () => {
    const problem = (was: string, now: string) => sh(`change_problem "${was}" "${now}"`).out
    expect(problem(`signed:${TEAM}`, `signed:${TEAM}`)).toBe('')
    expect(problem(`signed:${TEAM}`, 'local')).toContain("this download isn't")
    expect(problem(`signed:${TEAM}`, 'signed:ZZZZZ99999')).toContain('team ZZZZZ99999')
    expect(problem('local', `signed:${TEAM}`)).toBe('')
    expect(problem('local', 'local')).toBe('')
    expect(problem('none', 'local')).toBe('')
    const at = (s: string) => code.indexOf(s)
    // Both refusals (the pin's, then this one) come before install_app swaps anything.
    const check = code.slice(at('check_dest() {'), at('swap_in() {'))
    expect(check).toMatch(/change_problem "\$was" "\$kind"\)"\n\s*\[ -z "\$problem" \] \|\| fail/)
  })
})

describe('from a "Grover Local" install to the Apple-signed one', () => {
  const TEAM = 'ABCDE12345'

  it('only local → signed is a migration', () => {
    const is = (was: string, now: string) =>
      sh(`is_migration "${was}" "${now}" && echo y || echo n`).out
    expect(is('local', `signed:${TEAM}`)).toBe('y')
    expect(is('none', `signed:${TEAM}`)).toBe('n')
    expect(is(`signed:${TEAM}`, `signed:${TEAM}`)).toBe('n')
    expect(is('local', 'local')).toBe('n')
  })

  it('once the new app is in, the old part stops and its grants, pairing and identity go', () => {
    const at = (s: string) => code.indexOf(s)
    // Only once the new app is in place, so a failed copy leaves the old install running.
    const swap = at('swap_in "$dest" "$stage" "$old" ||')
    expect(swap).toBeGreaterThan(-1)
    expect(at('    stop_old_part\n')).toBeGreaterThan(swap)
    expect(at('    migrate_from_local\n')).toBeGreaterThan(swap)
    const body = code.slice(at('migrate_from_local() {'), at('app_running() {'))
    expect(body).toContain('tccutil reset All "$id"')
    expect(body).toContain('security delete-generic-password -s "$PART_ID"')
    expect(body).toContain('security delete-identity -Z "$old"')
    // The app's own key (its sign-in) stays: macOS asks once instead.
    expect(body).not.toContain('Safe Storage')
    const stop = code.slice(at('stop_old_part() {'), at('migrate_from_local() {'))
    expect(stop).toContain('launchctl bootout "gui/$(id -u)/${PART_ID}"')
    // An update with the same signer restarts the part instead.
    expect(code).toMatch(/elif \[ -n "\$updating" \]; then\n\s+launchctl kickstart -k/)
  })

  it('the person is told the signer changed and what to grant again', () => {
    const words = sh(`migration_steps ${TEAM}`).out
    for (const s of [
      `team ${TEAM}`,
      'instead of "Grover Local"',
      'Full Disk Access and Automation',
      'the microphone, the camera and screen',
      'turn them on again',
      'Grover Safe Storage',
      'Login Items',
    ])
      expect(words).toContain(s)
  })
})

describe('the team pin', () => {
  it('empty, any team or the local path; set, only that team and never an unsigned build', () => {
    const problem = (pin: string, kind: string) =>
      sh(`TEAM_PIN="${pin}"; pin_problem "${kind}"`).out
    expect(problem('', 'local')).toBe('')
    expect(problem('', 'signed:ZZZZZ99999')).toBe('')
    expect(problem('ABCDE12345', 'signed:ABCDE12345')).toBe('')
    expect(problem('ABCDE12345', 'signed:ZZZZZ99999')).toContain('not Grover')
    expect(problem('ABCDE12345', 'local')).toContain("isn't signed by Apple")
    const at = (s: string) => code.indexOf(s)
    expect(at('problem="$(pin_problem "$kind")"')).toBeLessThan(at('verify_signed "$app"'))
    expect(at('problem="$(pin_problem "$kind")"')).toBeLessThan(at('    ensure_identity'))
  })
})
