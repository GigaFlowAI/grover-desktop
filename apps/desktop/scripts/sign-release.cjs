#!/usr/bin/env node
// signs the release app with Apple's
// Developer ID, notarizes it and staples the ticket. It takes the ad hoc universal zip that
// scripts/release-app.cjs built and gives back the same app, signed for real:
//
//   node scripts/sign-release.cjs --zip <Grover-mac.zip> --out <dir> [--no-notarize]
//
//   GROVER_SIGN_IDENTITY   the "Developer ID Application" identity's SHA-1 (or its full name);
//                          optional with GROVER_KEYCHAIN: then the team's Developer ID
//                          Application identity in that keychain, by its hash
//   GROVER_TEAM_ID         its Apple Team ID (10 characters); written into the texts part as
//                          `GroverTeamID` before anything is signed, so the part answers only an
//                          app of this team and the app only a part of it
//   GROVER_KEYCHAIN        the keychain holding the identity (the release workflow's temporary
//                          one; optional when GROVER_SIGN_IDENTITY is given)
//   GROVER_NOTARY_KEY      path to the App Store Connect API key (.p8) notarytool signs in with
//   GROVER_NOTARY_KEY_ID   its Key ID
//   GROVER_NOTARY_ISSUER   its Issuer ID
//   GROVER_UPDATE_FEED     optional: the https address of the update
//                          feed; written with the team into Contents/Resources/update.json before
//                          anything is signed, so only a Developer ID build can update itself
//
//   <out>/Grover-mac.zip          the signed, notarized, stapled app
//   <out>/Grover-mac.zip.sha256   its SHA-256, as `shasum -a 256 -c` and install.sh read it
//   <out>/Grover-mac.dmg the same app and a link to /Applications, the
//                                 disk image signed, notarized and stapled too
//   <out>/Grover-mac.dmg.sha256   its SHA-256
//   <out>/install.sh this checkout's installer with TEAM_PIN set to the team, so
//                                 it installs only this team's builds; the copy inside the app too
//
// Inside out: every Mach-O file on its own, deepest first, then every bundle (helpers,
// frameworks, the texts part), then the app; each with the hardened runtime and a secure
// timestamp, and its own entitlements: the part's Node and launcher theirs, Electron's
// helpers JIT only, the app JIT and Apple Events; never library validation off. The release
// workflow runs it in its own job, from the tag's checkout with no `pnpm install`, so no dependency
// code ever runs where the certificate is. It never opens the app. macOS only; Node builtins only.
'use strict'

const { execFileSync, spawnSync } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { FLAVOURS } = require('../build/flavour.cjs')
const { ZIP, checksumLine, isMachO } = require('./release-app.cjs')
const { FILES } = require('./update-feed.cjs')

const DESKTOP = path.join(__dirname, '..')
const BUILD = path.join(DESKTOP, 'build')
const RELEASE = FLAVOURS.release
const APP = `${RELEASE.productName}.app`
const PART_DIR = 'Contents/Library/LoginItems/Grover.app'
/** the disk image a person downloads, and what it holds besides the app. */
const DMG = FILES.dmg
const DMG_VOLUME = RELEASE.productName
/** the update settings the sign job seals into the app (src/main/updates reads them). */
const UPDATE_JSON = 'Contents/Resources/update.json'
/** the installer's copy inside the app (its update button runs it), and the published one. */
const APP_INSTALLER = 'Contents/Resources/update/install.sh'
const INSTALLER = FILES.installer
const USAGE =
  'Usage: node scripts/sign-release.cjs --zip <Grover-mac.zip> --out <dir> [--no-notarize]'

/** The entitlements each kind of code is signed with (files under build/). */
const ENTITLEMENTS = Object.freeze({
  node: 'messages/node.entitlements',
  launcher: 'messages/launcher.entitlements',
  /** The app bundle: JIT and Apple Events. */
  browser: 'entitlements.mac.plist',
  /** Electron's helpers (renderer, GPU, plugin): JIT only, never Apple Events. */
  helpers: 'entitlements.helpers.plist',
})

// ── Pure parts (build/sign-order.rules.spec.ts) ──

function parseArgs(argv) {
  const o = { zip: '', out: '', notarize: true, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') continue
    else if (a === '--zip') o.zip = argv[++i] ?? ''
    else if (a === '--out') o.out = argv[++i] ?? ''
    else if (a === '--no-notarize') o.notarize = false
    else if (a === '--help' || a === '-h') o.help = true
    else throw new Error(`unknown option ${a}\n${USAGE}`)
  }
  if (o.help) return o
  if (!o.zip) throw new Error(`--zip needs the release zip\n${USAGE}`)
  if (!o.out) throw new Error(`--out needs a folder\n${USAGE}`)
  o.zip = path.resolve(o.zip)
  o.out = path.resolve(o.out)
  return o
}

const TEAM = /^[A-Z0-9]{10}$/
const SHA1 = /^[0-9A-F]{40}$/i

/**
 * what to sign with, from the environment, or the names that are missing. Credentials
 * arrive only as environment variables and files the workflow made; nothing here holds one.
 */
function signingConfig(env, notarize) {
  const val = (k) => (env[k] ?? '').trim()
  const want = ['GROVER_TEAM_ID']
  if (notarize) want.push('GROVER_NOTARY_KEY', 'GROVER_NOTARY_KEY_ID', 'GROVER_NOTARY_ISSUER')
  const missing = want.filter((k) => !val(k))
  if (!val('GROVER_SIGN_IDENTITY') && !val('GROVER_KEYCHAIN'))
    missing.unshift('GROVER_SIGN_IDENTITY (or GROVER_KEYCHAIN)')
  if (missing.length) return { problem: `missing ${missing.join(', ')}` }
  const team = val('GROVER_TEAM_ID')
  if (!TEAM.test(team)) return { problem: `GROVER_TEAM_ID is not a 10-character Apple Team ID` }
  // optional; a feed that isn't https never goes into an app.
  const feed = val('GROVER_UPDATE_FEED') || null
  if (feed && !/^https:\/\/[^\s"]+$/.test(feed))
    return { problem: 'GROVER_UPDATE_FEED must be an https address' }
  // null: looked up in the keychain by team (developerIdHash). A name must be Apple's Developer ID
  // for this team; a hash is checked against the signed app (the team on both bundles).
  const identity = val('GROVER_SIGN_IDENTITY') || null
  if (identity && !SHA1.test(identity) && !developerIdName(identity, team))
    return {
      problem: `GROVER_SIGN_IDENTITY must be a SHA-1 or "Developer ID Application: … (${team})"`,
    }
  return {
    identity,
    team,
    keychain: val('GROVER_KEYCHAIN') || null,
    feed,
    notary: notarize
      ? {
          key: val('GROVER_NOTARY_KEY'),
          keyId: val('GROVER_NOTARY_KEY_ID'),
          issuer: val('GROVER_NOTARY_ISSUER'),
        }
      : null,
  }
}

/** Is `name` a Developer ID Application identity of `team`? */
const developerIdName = (name, team) =>
  name.startsWith('Developer ID Application: ') && name.endsWith(` (${team})`)

/**
 * the "Developer ID Application" identity of `team` in `security find-identity -v -p
 * codesigning` output: its SHA-1, or null. The workflow signs by hash, so a second certificate of
 * the same name can never make the choice ambiguous.
 */
function developerIdHash(listing, team) {
  for (const line of listing.split('\n')) {
    const m = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(.+)"\s*$/.exec(line)
    if (m && developerIdName(m[2], team)) return m[1]
  }
  return null
}

const depth = (rel) => rel.split('/').length
const isBundle = (rel) => /\.(app|framework|xpc|bundle|plugin|appex)$/.test(rel)
const inPart = (rel) => rel === PART_DIR || rel.startsWith(`${PART_DIR}/`)

/** Which entitlements a piece of code gets, or null for none. */
function entitlementsFor(rel) {
  if (rel === `${PART_DIR}/Contents/MacOS/node`) return ENTITLEMENTS.node
  if (rel === `${PART_DIR}/Contents/MacOS/Grover` || rel === PART_DIR) return ENTITLEMENTS.launcher
  // Electron's helpers (renderer, GPU, plugin) run V8 too: JIT, but never the app's Apple Events.
  if (/^Contents\/Frameworks\/[^/]+\.app$/.test(rel)) return ENTITLEMENTS.helpers
  if (rel === '') return ENTITLEMENTS.browser
  return null
}

/**
 * the signing order, inside out. `entries` are the app's code, relative to the `.app`
 * (posix): `{ rel, kind: 'macho' | 'bundle' }`, symlinks already left out. Every Mach-O file goes
 * first, deepest first (a bundle's main executable too: the bundle signs it again with its own
 * identifier and entitlements), then the bundles, deepest first, then the app itself (`rel` ''),
 * last, so each signature seals what is already signed inside it. Ties keep a stable order.
 */
function signPlan(entries) {
  const files = entries.filter((e) => e.kind === 'macho')
  const bundles = entries.filter((e) => e.kind === 'bundle' && e.rel !== '')
  const order = (a, b) =>
    depth(b.rel) - depth(a.rel) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)
  const steps = [...files.sort(order), ...bundles.sort(order), { rel: '', kind: 'bundle' }]
  return steps.map((e) => ({ rel: e.rel, entitlements: entitlementsFor(e.rel) }))
}

/** The codesign call for one step: hardened runtime, secure timestamp, by the identity's hash. */
function codesignArgs(step, app, cfg) {
  const args = ['--force', '--options', 'runtime', '--timestamp']
  if (step.entitlements) args.push('--entitlements', path.join(BUILD, step.entitlements))
  if (cfg.keychain) args.push('--keychain', cfg.keychain)
  args.push('--sign', cfg.identity, step.rel ? path.join(app, step.rel) : app)
  return args
}

/**
 * the requirement a release bundle signed by this team must meet: Apple's anchor,
 * its bundle id and the team, the same clause the texts part and the app's listener check use.
 */
const teamRequirement = (identifier, team) =>
  `anchor apple generic and identifier "${identifier}" and certificate leaf[subject.OU] = "${team}"`

/**
 * stricter, for the build's own check: the leaf is Apple's Developer ID Application
 * certificate (its marker extensions), not merely some Apple-issued certificate of the team.
 */
const developerIdRequirement = (identifier, team) =>
  `${teamRequirement(identifier, team)} and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists`

/** The Team ID in `codesign -dv` output (stderr), or null ("not set" for ad hoc or self-signed). */
function teamIn(display) {
  const m = /^TeamIdentifier=(.+)$/m.exec(display)
  return m && TEAM.test(m[1].trim()) ? m[1].trim() : null
}

/** notarytool's call: submit the zip with the API key and wait for Apple's verdict, as JSON. */
function notaryArgs(zip, notary) {
  return [
    'notarytool',
    'submit',
    zip,
    '--key',
    notary.key,
    '--key-id',
    notary.keyId,
    '--issuer',
    notary.issuer,
    '--wait',
    '--timeout',
    '1h',
    '--output-format',
    'json',
  ]
}

/** notarytool's JSON answer: `{ id, status }`; only "Accepted" passes. */
function notaryOutcome(stdout) {
  let parsed
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return { id: null, accepted: false, status: 'unreadable answer from notarytool' }
  }
  const id = typeof parsed.id === 'string' ? parsed.id : null
  const status = typeof parsed.status === 'string' ? parsed.status : 'no status'
  return { id, accepted: status === 'Accepted', status }
}

/**
 * `update.json`, sealed into the app by its signature: the feed and the team the
 * app was signed by. The app updates only when its own signature carries this team.
 */
const updateJson = (feed, team) => `${JSON.stringify({ feed, team }, null, 2)}\n`

/**
 * the disk image: a folder holding the app and a link to /Applications (drag to
 * install), compressed read-only. Made from the signed, stapled app.
 */
const dmgCreateArgs = (folder, dmg) => [
  'create',
  '-volname',
  DMG_VOLUME,
  '-srcfolder',
  folder,
  '-fs',
  'HFS+',
  '-format',
  'UDZO',
  '-ov',
  dmg,
]

/** the disk image signed by the same identity (a secure timestamp; no runtime: not code). */
function dmgSignArgs(dmg, cfg) {
  const args = ['--force', '--timestamp']
  if (cfg.keychain) args.push('--keychain', cfg.keychain)
  args.push('--sign', cfg.identity, dmg)
  return args
}

/** Gatekeeper's question for a downloaded disk image (open, not exec). */
const gatekeeperDmgArgs = (dmg) => [
  '-a',
  '-t',
  'open',
  '--context',
  'context:primary-signature',
  '-vv',
  dmg,
]

/**
 * install.sh with `TEAM_PIN` set to the team that signs, so nobody edits it by hand
 * and an installer published with a signed release takes only that team's builds. Throws when the
 * line isn't there exactly once, or already names another team.
 */
function pinInstaller(text, team) {
  if (!TEAM.test(team)) throw new Error(`not an Apple Team ID: ${team}`)
  const pins = text.match(/^TEAM_PIN="[^"\n]*"$/gm) ?? []
  if (pins.length !== 1) throw new Error(`install.sh has ${pins.length} TEAM_PIN lines, not one`)
  const line = `TEAM_PIN="${team}"`
  if (pins[0] !== 'TEAM_PIN=""' && pins[0] !== line)
    throw new Error(`install.sh is pinned to another team (${pins[0]}), not ${team}`)
  return text.replace(pins[0], line)
}

/**
 * Gatekeeper is switched off on this Mac (`spctl` then accepts anything and says so): its answer
 * proves nothing. A build runner may be set up like that; a person's Mac is asked again by install.sh
 * and by macOS itself.
 */
const gatekeeperOff = (out) => /^override=security disabled$/m.test(out)

/** Gatekeeper's verdict (`spctl -a -vv`, on stderr) says it is notarized Developer ID. */
const gatekeeperNotarized = (out) =>
  /: accepted\b/.test(out) && /^source=Notarized Developer ID$/m.test(out)

/**
 * throws unless Gatekeeper calls `what` notarized Developer ID. With Gatekeeper off, Apple's
 * "Accepted" and the stapled ticket (`stapler validate`, both checked just before) stand alone.
 */
function checkVerdict(verdict, what, log = console.log) {
  if (gatekeeperOff(verdict))
    return log(`sign-release: Gatekeeper is off on this Mac; ${what} has Apple's stapled ticket`)
  if (!gatekeeperNotarized(verdict))
    throw new Error(`Gatekeeper does not see a notarized Developer ID ${what}:\n${verdict}`)
}

// ── The signing (macOS only) ──

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts })

/** stdout and stderr together (codesign -dv and spctl answer on stderr); throws on failure. */
function both(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed:\n${r.stdout}${r.stderr}`)
  return `${r.stdout}${r.stderr}`
}

/** The app's code, for signPlan: bundles and Mach-O files, never through a symlink. */
function codeIn(app) {
  const out = [{ rel: '', kind: 'bundle' }]
  const visit = (rel) => {
    const abs = path.join(app, rel)
    for (const name of fs.readdirSync(abs).sort()) {
      const r = rel ? `${rel}/${name}` : name
      const st = fs.lstatSync(path.join(app, r))
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        if (isBundle(r)) out.push({ rel: r, kind: 'bundle' })
        visit(r)
      } else if (st.isFile()) {
        const fd = fs.openSync(path.join(app, r), 'r')
        const head = Buffer.alloc(4)
        const n = fs.readSync(fd, head, 0, 4, 0)
        fs.closeSync(fd)
        if (n === 4 && isMachO(head)) out.push({ rel: r, kind: 'macho' })
      }
    }
  }
  visit('')
  return out
}

const plistValue = (file, key) => {
  try {
    return run('plutil', ['-extract', key, 'raw', '-o', '-', file], { stdio: 'pipe' }).trim()
  } catch {
    return null
  }
}

/** submit a zip or a disk image to Apple and wait; throws with Apple's log unless accepted. */
function notarize(file, notary) {
  console.log(`sign-release: notarizing ${path.basename(file)} (notarytool, waits for Apple)…`)
  let answer
  try {
    answer = run('xcrun', notaryArgs(file, notary))
  } catch (e) {
    answer = e.stdout ?? ''
  }
  const outcome = notaryOutcome(answer)
  if (!outcome.accepted) {
    if (outcome.id) {
      const log = ['notarytool', 'log', outcome.id, '--key', notary.key, '--key-id', notary.keyId]
      try {
        console.error(run('xcrun', [...log, '--issuer', notary.issuer]))
      } catch {
        // the log is a help, not the verdict
      }
    }
    throw new Error(`notarization: ${outcome.status}${outcome.id ? ` (${outcome.id})` : ''}`)
  }
  console.log(`sign-release: notarized (${outcome.id})`)
}

function sign(args, cfg) {
  if (process.platform !== 'darwin') throw new Error('signing runs only on a Mac')
  if (!cfg.identity) {
    const listing = run('security', ['find-identity', '-v', '-p', 'codesigning', cfg.keychain])
    const hash = developerIdHash(listing, cfg.team)
    if (!hash)
      throw new Error(
        `no valid "Developer ID Application: … (${cfg.team})" identity in ${cfg.keychain}`,
      )
    cfg = { ...cfg, identity: hash }
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'grover-sign-'))
  try {
    // 1. The ad hoc build, unpacked.
    run('ditto', ['-x', '-k', args.zip, work])
    const app = path.join(work, APP)
    const part = path.join(app, PART_DIR)
    const info = path.join(app, 'Contents', 'Info.plist')
    const partInfo = path.join(part, 'Contents', 'Info.plist')
    if (plistValue(info, 'CFBundleIdentifier') !== RELEASE.bundleId)
      throw new Error(`${args.zip} is not the release app (${RELEASE.bundleId})`)
    if (plistValue(partInfo, 'CFBundleIdentifier') !== RELEASE.messagesBundleId)
      throw new Error(`the app has no texts part (${RELEASE.messagesBundleId})`)

    // 2. the team in the part, sealed by the part's signature below; no local pin.
    run('plutil', ['-replace', 'GroverTeamID', '-string', cfg.team, partInfo])
    if (plistValue(partInfo, 'GroverCertHash') !== null)
      run('plutil', ['-remove', 'GroverCertHash', partInfo])
    // the update feed and the team, sealed by the app's signature below.
    if (cfg.feed) fs.writeFileSync(path.join(app, UPDATE_JSON), updateJson(cfg.feed, cfg.team))
    // the installer inside the app takes only this team (a build from before it had one has none).
    const inner = path.join(app, APP_INSTALLER)
    if (fs.existsSync(inner))
      fs.writeFileSync(inner, pinInstaller(fs.readFileSync(inner, 'utf8'), cfg.team))
    run('xattr', ['-cr', app])

    // 3. Inside out.
    const plan = signPlan(codeIn(app))
    console.log(`sign-release: signing ${plan.length} pieces of code inside out…`)
    for (const step of plan) run('codesign', codesignArgs(step, app, cfg))

    // 4. Checked: the whole tree, the team on both bundles, and the requirements each side asks.
    run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'inherit' })
    for (const [bundle, id] of [
      [app, RELEASE.bundleId],
      [part, RELEASE.messagesBundleId],
    ]) {
      const team = teamIn(both('codesign', ['-dv', '--verbose=2', bundle]))
      if (team !== cfg.team) throw new Error(`${bundle} is signed by team ${team}, not ${cfg.team}`)
      run('codesign', [
        '--verify',
        '--strict',
        `-R=${developerIdRequirement(id, cfg.team)}`,
        bundle,
      ])
    }

    // 5. Notarized and stapled; Gatekeeper must then call it notarized Developer ID.
    if (cfg.notary) {
      const upload = path.join(work, 'notarize.zip')
      run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, upload])
      notarize(upload, cfg.notary)
      fs.rmSync(upload, { force: true })
      run('xcrun', ['stapler', 'staple', app], { stdio: 'inherit' })
      run('xcrun', ['stapler', 'validate', app], { stdio: 'inherit' })
      checkVerdict(both('spctl', ['-a', '-vv', '-t', 'exec', app]), 'app')
      run('codesign', ['--verify', '--deep', '--strict', app])
    }

    // 6. Zipped again, with its checksum.
    fs.mkdirSync(args.out, { recursive: true })
    const zip = path.join(args.out, ZIP)
    fs.rmSync(zip, { force: true })
    run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip])
    const sha = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex')
    fs.writeFileSync(`${zip}.sha256`, checksumLine(sha, ZIP))
    console.log(`sign-release: ${zip}\nsign-release: sha256 ${sha}`)

    // 7. the disk image, from the same stapled app, signed, notarized and stapled itself.
    const folder = path.join(work, 'dmg')
    fs.mkdirSync(folder)
    run('ditto', [app, path.join(folder, APP)])
    fs.symlinkSync('/Applications', path.join(folder, 'Applications'))
    const dmg = path.join(args.out, DMG)
    fs.rmSync(dmg, { force: true })
    // hdiutil sometimes answers "Resource busy" on a fresh runner: once more after a pause.
    try {
      run('hdiutil', dmgCreateArgs(folder, dmg), { stdio: 'inherit' })
    } catch {
      execFileSync('sleep', ['10'])
      run('hdiutil', dmgCreateArgs(folder, dmg), { stdio: 'inherit' })
    }
    run('codesign', dmgSignArgs(dmg, cfg))
    const dmgTeam = teamIn(both('codesign', ['-dv', '--verbose=2', dmg]))
    if (dmgTeam !== cfg.team)
      throw new Error(`${DMG} is signed by team ${dmgTeam}, not ${cfg.team}`)
    if (cfg.notary) {
      notarize(dmg, cfg.notary)
      run('xcrun', ['stapler', 'staple', dmg], { stdio: 'inherit' })
      run('xcrun', ['stapler', 'validate', dmg], { stdio: 'inherit' })
      checkVerdict(both('spctl', gatekeeperDmgArgs(dmg)), 'disk image')
    }
    const dmgSha = crypto.createHash('sha256').update(fs.readFileSync(dmg)).digest('hex')
    fs.writeFileSync(`${dmg}.sha256`, checksumLine(dmgSha, DMG))
    console.log(`sign-release: ${dmg}\nsign-release: sha256 ${dmgSha}`)

    // 8. the installer published beside them, pinned to the team, from this checkout.
    fs.writeFileSync(
      path.join(args.out, INSTALLER),
      pinInstaller(fs.readFileSync(path.join(__dirname, INSTALLER), 'utf8'), cfg.team),
    )
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

module.exports = {
  USAGE,
  PART_DIR,
  ENTITLEMENTS,
  DMG,
  UPDATE_JSON,
  APP_INSTALLER,
  pinInstaller,
  gatekeeperOff,
  checkVerdict,
  updateJson,
  dmgCreateArgs,
  dmgSignArgs,
  gatekeeperDmgArgs,
  parseArgs,
  signingConfig,
  developerIdHash,
  codeIn,
  entitlementsFor,
  signPlan,
  codesignArgs,
  teamRequirement,
  developerIdRequirement,
  teamIn,
  notaryArgs,
  notaryOutcome,
  gatekeeperNotarized,
}

if (require.main === module) {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (e) {
    console.error(`sign-release: ${e.message}`)
    process.exit(2)
  }
  if (args.help) {
    console.log(USAGE)
    process.exit(0)
  }
  const cfg = signingConfig(process.env, args.notarize)
  if (cfg.problem) {
    console.error(`sign-release: ${cfg.problem}`)
    process.exit(2)
  }
  try {
    sign(args, cfg)
  } catch (e) {
    console.error(`sign-release: ${e.message}`)
    process.exit(1)
  }
}
