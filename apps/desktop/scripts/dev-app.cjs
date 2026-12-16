#!/usr/bin/env node
// `pnpm desktop:dev-app` builds the unsigned Mac app
// for trying Grover on this Mac, installs it in /Applications and prints the next steps. It
// never opens the app, and never reads Messages, Contacts or the Apple ID.
//
//   node scripts/dev-app.cjs                 Grover (Dev).app against local dev (http://app.localhost:3000)
//   node scripts/dev-app.cjs --origin URL    the dev build against another local host
//   node scripts/dev-app.cjs --platform      Grover.app against the Grover platform (sign-in and pairing; no texts)
//   node scripts/dev-app.cjs --write-env     also writes any local dev line the defaults miss into .env (a backup first)
//   node scripts/dev-app.cjs --no-install    leaves the app in dist/ only
//   node scripts/dev-app.cjs --sign NAME     signs with that identity (default: "Grover Dev" if made, else ad hoc)
//
// How the app is made: Electron's own prebuilt app (`pnpm --dir apps/desktop setup` fetches it) is
// copied, renamed by its Info.plist (name, bundle ids, URL scheme), given the bundled main process
// and preload in Resources/app, and signed. No packager is needed for a dev build; the signed and
// notarized release is the release workflow's. The Messages part (texts) is built by `build/messages-part.cjs`,
// only into an app signed with a known certificate ("Grover Dev", scripts/dev-identity.sh): the
// part answers only that certificate. Electron's fuses are set as the release's
// before signing, so the signed app's binary runs no other code.
'use strict'

const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { buildOrigin, flavourNamed, PLATFORM_ORIGIN } = require('../build/flavour.cjs')

const DESKTOP = path.join(__dirname, '..')
const REPO = path.join(DESKTOP, '..', '..')
const MESSAGES_PART = path.join(DESKTOP, 'build', 'messages-part.cjs')
const DOWNLOAD_PLACEHOLDER = 'https://example.com/grover-desktop-dev'
const DEFAULT_APP_ORIGIN = 'http://localhost:3000'

// ── Pure parts (build/dev-app.rules.spec.ts) ──

const USAGE = `Usage: pnpm desktop:dev-app [--platform | --origin <url>] [--write-env] [--no-install] [--sign <identity>]`

/** The command line. Unknown flags are an error, so a typo never builds the wrong app. */
function parseArgs(argv) {
  const o = {
    flavour: 'dev',
    origin: null,
    writeEnv: false,
    install: true,
    sign: null,
    help: false,
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--')
      continue // pnpm passes its separator through
    else if (a === '--platform') o.flavour = 'release'
    else if (a === '--origin') o.origin = argv[++i] ?? ''
    else if (a === '--write-env') o.writeEnv = true
    else if (a === '--no-install') o.install = false
    else if (a === '--sign') o.sign = argv[++i] ?? ''
    else if (a === '--help' || a === '-h') o.help = true
    else throw new Error(`unknown option ${a}\n${USAGE}`)
  }
  if (o.flavour === 'release' && o.origin)
    throw new Error('--platform always uses the Grover platform; leave out --origin')
  if (o.flavour === 'release' && o.writeEnv)
    throw new Error('--write-env sets local dev lines; it has nothing to write with --platform')
  if (o.sign === '') throw new Error('--sign needs an identity name')
  if (o.origin === '') throw new Error('--origin needs a URL')
  return o
}

/** The flavour and its origin (a dev build takes only a local host). */
function buildOf(args) {
  const flavour = flavourNamed(args.flavour)
  return { flavour, origin: buildOrigin(flavour, args.origin) }
}

const appFolder = (flavour) => `${flavour.productName}.app`

/** Resources/app/package.json: Electron names the app, its support folder and its Keychain item from it. */
function appPackageJson(flavour, version) {
  return {
    name: flavour.name === 'dev' ? 'grover-desktop-dev' : 'grover-desktop',
    productName: flavour.productName,
    version,
    private: true,
    main: 'dist/main.js',
  }
}

/** The app's icon in Contents/Resources: the flavour's build/<icon>, under one name. */
const APP_ICON = 'icon.icns'

/** Electron's own icon, removed from the app so nothing shows it. */
const ELECTRON_ICON = 'electron.icns'

/** The browser part's Info.plist values. */
function plistValues(flavour, version) {
  return [
    ['CFBundleIdentifier', 'string', flavour.bundleId],
    // The executable is renamed too: Electron reads an executable named "Electron" as an
    // unpackaged app (`app.isPackaged` false), which would open the dev-only paths. Its helpers
    // keep Electron's names, which is where Electron looks for them first.
    ['CFBundleExecutable', 'string', flavour.productName],
    ['CFBundleName', 'string', flavour.productName],
    ['CFBundleDisplayName', 'string', flavour.productName],
    ['CFBundleShortVersionString', 'string', version],
    ['CFBundleVersion', 'string', version],
    // The Grover icon in place of Electron's (assembleApp copies the flavour's icon there).
    ['CFBundleIconFile', 'string', APP_ICON],
    [
      'CFBundleURLTypes',
      'json',
      JSON.stringify([{ CFBundleURLName: flavour.bundleId, CFBundleURLSchemes: [flavour.scheme] }]),
    ],
  ]
}

/** the browser part asks for no Apple Events; only the Messages part does. */
const PLIST_REMOVED = ['NSAppleEventsUsageDescription']

/** Electron's helpers keep their names; their ids move under the app's own. */
function helperBundleId(electronId, bundleId) {
  const base = 'com.github.Electron'
  return electronId.startsWith(base)
    ? bundleId + electronId.slice(base.length)
    : `${bundleId}.helper`
}

/**
 * Electron's fuses, set in the framework binary before it is signed. The Messages
 * part answers any process signed as this app, so the app's binary must not run other code: no
 * `ELECTRON_RUN_AS_NODE`, no `NODE_OPTIONS`, no `--inspect`. The release sets the same three in
 * build/electron-builder.config.cjs (`electronFuses`). The two asar fuses stay off: a dev app
 * loads `Resources/app` as a folder (sealed by its signature), not an asar.
 *
 * The wire (Electron's fuse format, as @electron/fuses writes it): the sentinel, a version byte
 * (1), a length byte, then one byte per fuse: '0' off, '1' on, 'r' removed. A universal binary
 * holds one wire per architecture; every one is set.
 */
const FUSE_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'
const FUSE = Object.freeze({
  runAsNode: 0,
  enableCookieEncryption: 1,
  enableNodeOptionsEnvironmentVariable: 2,
  enableNodeCliInspectArguments: 3,
})
const DEV_FUSES = Object.freeze({
  runAsNode: false,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
})
const FUSE_OFF = 0x30
const FUSE_ON = 0x31

/** Where Electron keeps its fuse wire in a Mac app. */
const fuseBinary = (app) =>
  path.join(app, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Electron Framework')

/** Every fuse wire's offset (the version byte) in a binary. */
function fuseWires(buf) {
  const at = []
  const sentinel = Buffer.from(FUSE_SENTINEL, 'latin1')
  for (let i = buf.indexOf(sentinel); i !== -1; i = buf.indexOf(sentinel, i + 1))
    at.push(i + sentinel.length)
  return at
}

/**
 * Sets `fuses` (name → on) in every wire of `buf`, in place; returns how many wires. Throws when
 * there is no wire, a wire's version isn't 1, or a fuse is past its end or removed: a build never
 * ships with a fuse it meant to set left as Electron's default.
 */
function setFuses(buf, fuses) {
  const wires = fuseWires(buf)
  if (!wires.length) throw new Error("Electron's fuse wire isn't in its framework binary")
  for (const w of wires) {
    if (buf[w] !== 1) throw new Error(`unknown fuse wire version ${buf[w]}`)
    const length = buf[w + 1]
    for (const [name, on] of Object.entries(fuses)) {
      const i = FUSE[name]
      if (i === undefined) throw new Error(`unknown fuse ${name}`)
      if (i >= length) throw new Error(`fuse ${name} isn't in this Electron`)
      const at = w + 2 + i
      if (buf[at] !== FUSE_OFF && buf[at] !== FUSE_ON)
        throw new Error(`fuse ${name} was removed from this Electron`)
      buf[at] = on ? FUSE_ON : FUSE_OFF
    }
  }
  return wires.length
}

/** Each wire's fuses as name → on (or null when not '0'/'1'), to check what was written. */
function readFuses(buf) {
  return fuseWires(buf).map((w) => {
    const out = {}
    for (const [name, i] of Object.entries(FUSE)) {
      const b = i < buf[w + 1] ? buf[w + 2 + i] : undefined
      out[name] = b === FUSE_ON ? true : b === FUSE_OFF ? false : null
    }
    return out
  })
}

/** the dev app's fuses are set and read back; any wire not as wanted stops the build. */
function fuseApp(app) {
  const file = fuseBinary(app)
  const buf = fs.readFileSync(file)
  setFuses(buf, DEV_FUSES)
  fs.writeFileSync(file, buf)
  const wrong = readFuses(fs.readFileSync(file)).filter((w) =>
    Object.entries(DEV_FUSES).some(([name, on]) => w[name] !== on),
  )
  if (wrong.length) throw new Error("Electron's fuses didn't take")
}

/**
 * the SHA-1 of the certificate `identity` signs with, the hash the Messages part
 * pins; null for ad hoc ('-') or a name this Mac has no valid identity for.
 */
function certHashOf(identity, listing) {
  if (identity === '-') return null
  if (/^[0-9A-Fa-f]{40}$/.test(identity)) return identity.toUpperCase()
  return identityHash(listing, identity)
}

/**
 * The SHA-1 of the first valid identity named `name` in `security find-identity` output, or null.
 * codesign is given the hash, so a second certificate of the same name can't make it ambiguous.
 */
function identityHash(listing, name) {
  for (const line of listing.split('\n')) {
    const m = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(.*)"\s*$/.exec(line)
    if (m && m[2] === name) return m[1]
  }
  return null
}

/**
 * `KEY=value` (or `KEY: value`) lines of a .env file; the last one of a name wins, as dotenv reads
 * it. A quoted value is what is inside its quotes (a comment after it is ignored); an unquoted one
 * ends at ` #`, as task reads it. No `$VAR` expansion: the lines dev-app reads are plain origins.
 */
function parseEnv(text) {
  const out = {}
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*[=:]\s*(.*)$/.exec(line)
    if (!m) continue
    const q = /^(['"])(.*?)\1(?:\s+#.*)?\s*$/.exec(m[2])
    out[m[1]] = q ? q[2] : m[2].replace(/\s+#.*$/, '').trim()
  }
  return out
}

/**
 * The .env lines local dev needs for this build: the web and
 * API serve the build's host as the Grover platform, and the download address turns pairing on.
 * `under` is what `task` reads below .env (~/.config/grover-dev/.env, the old ~/.config/grover/.env, then the committed defaults in
 * .env.example): for the default origin the defaults already hold every line. Each
 * line says whether it is already set. Pure: nothing is written here.
 */
function envPlan(text, origin, under = {}) {
  const env = { ...under, ...parseEnv(text) }
  const appOrigin = env.APP_ORIGIN || DEFAULT_APP_ORIGIN
  const host = new URL(origin).hostname
  const list = (v) =>
    (v ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  const origins = [...new Set([...list(env.APP_ORIGINS), appOrigin, origin])]
  const want = [['APP_ORIGINS', origins.join(',')]]
  // APP_ORIGIN always counts as one of APP_ORIGINS: the build's origin need only be in one.
  const served = new Set([...list(env.APP_ORIGINS), appOrigin])
  // The build's host is the Grover platform only when it isn't the web app's own host (APP_ORIGIN).
  if (host !== new URL(appOrigin).hostname)
    want.push(['GROVER_PLATFORM_HOST', host], ['PROPERTY_ORIGIN', appOrigin])
  want.push(['LOCAL_DESKTOP_DOWNLOAD_URL', env.LOCAL_DESKTOP_DOWNLOAD_URL || DOWNLOAD_PLACEHOLDER])
  return want.map(([key, value]) => ({
    key,
    value,
    ok: key === 'APP_ORIGINS' ? served.has(origin) : env[key] === value,
  }))
}

/** The .env text with the plan's missing lines set: an existing line is replaced, a new one added. */
function applyEnv(text, plan) {
  let lines = text.split('\n')
  const added = []
  for (const { key, value, ok } of plan) {
    if (ok) continue
    const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`)
    const at = lines.map((l, i) => (re.test(l) ? i : -1)).filter((i) => i >= 0)
    if (at.length) {
      const last = at[at.length - 1]
      lines = lines.map((l, i) => (i === last ? `${key}=${value}` : l))
    } else added.push(`${key}=${value}`)
  }
  if (!added.length) return lines.join('\n')
  const body = lines.join('\n').replace(/\n*$/, '\n')
  return `${body}\n# pnpm desktop:dev-app: Grover (Dev) against local dev\n${added.join('\n')}\n`
}

/** What the person does next, in order. Plain steps; the runbook has the same ones. */
function nextSteps(a) {
  const { flavour, origin, app, signedWith, texts, env, envWritten } = a
  const out = []
  out.push(`Built: ${app}`)
  out.push(
    `  ${flavour.productName}, bundle id ${flavour.bundleId}, talks only to ${origin}; signed ${
      signedWith === '-'
        ? 'ad hoc (run scripts/dev-identity.sh once to keep grants across rebuilds)'
        : `with "${a.signedName ?? signedWith}"`
    }; not notarized.`,
  )
  out.push(
    texts
      ? '  Texts: included (the Messages part).'
      : flavour.name === 'dev' && signedWith === '-'
        ? '  Texts: not in this build: texts need the "Grover Dev" signing identity, so the texts part can tell this app from any other program. Run apps/desktop/scripts/dev-identity.sh once, then run this command again. Sign-in and browser tabs work now.'
        : '  Texts: not in this build yet: this checkout has no apps/desktop/build/messages-part.cjs. Update it from main and run this command again. Sign-in and browser tabs work now.',
  )
  out.push('')
  if (flavour.name === 'release') {
    out.push(
      `This build talks to the Grover platform (${PLATFORM_ORIGIN}). You can sign in, use Grover and`,
      'connect this Mac (pairing no longer waits on LOCAL_DESKTOP_DOWNLOAD_URL), but it has no texts:',
      'for texts on the platform, use the command-line install (the public grover-desktop README).',
      'Local dev with texts: run this command again without --platform.',
      '',
      'Next:',
      `  1. Open it: open "${app}"   (if macOS refuses: right-click it in Finder, Open, Open)`,
      '  2. Sign in with your Grover account.',
    )
    return out.join('\n')
  }
  const missing = env ? env.filter((l) => !l.ok) : []
  if (envWritten) {
    out.push('.env: these lines were written (your old file is .env.before-dev-app):')
    for (const l of missing) out.push(`  ${l.key}=${l.value}`)
  } else if (missing.length) {
    out.push('.env: set these lines (replace any line of the same name; nothing was changed;')
    out.push('      or run again with --write-env to write them, keeping a backup):')
    for (const l of missing) out.push(`  ${l.key}=${l.value}`)
  } else
    out.push(
      '.env: nothing to set: the local defaults (.env.example) and your .env cover this build.',
    )
  out.push('')
  out.push(
    'Next:',
    `  1. Start local dev: task dev:up${missing.length ? ' (restart it after changing .env)' : ''}.`,
    `  2. Open the app: open "${app}"`,
    '     The first time, if macOS refuses it: right-click it in Finder, Open, Open.',
    `  3. Sign in, in the app's window (${origin}).`,
    `  4. Connect this Mac: in a browser, sign in at ${origin}/account/connections, open Grover desktop,`,
    '     tap Connect, right-click "Open the Grover desktop app" and Copy Link. Then in the app:',
    '     Developer > Pair with a Link from the Clipboard.',
  )
  if (texts)
    out.push(
      '  5. Turn on texts: Developer menu > Turn on Texts, and Allow in the "Grover" dialog. Then grant',
      '     Full Disk Access to "Grover" (the texts part inside the app; System Settings > Privacy &',
      "     Security > Full Disk Access). If texts still don't show, Turn off Texts and Turn on Texts.",
      '  6. In the chat: "what are my last texts?", then ask for a draft text to yourself and tap Send;',
      '     allow Automation ("control Messages") the first time.',
    )
  out.push(
    `  ${texts ? 7 : 5}. Browser tabs: ask Grover to open a web page; it opens in a tab of the app.`,
    '',
    'Use a test Apple ID for anything you record. Uninstall: apps/desktop/scripts/dev-uninstall.sh',
  )
  return out.join('\n')
}

// ── The build (macOS only) ──

const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...opts })

/** Removes a folder this script made, only below one of the folders it writes to. */
function removeOwn(dir) {
  const ok = [path.join(DESKTOP, 'dist'), '/Applications', path.join(os.homedir(), 'Applications')]
  const under = ok.some((p) => dir.startsWith(p + path.sep))
  const ours = dir.endsWith('.app') || dir.includes(`${path.sep}.stage-`)
  if (!under || !ours) throw new Error(`refusing to remove ${dir}`)
  fs.rmSync(dir, { recursive: true, force: true })
}

function electronApp() {
  const pkg = require.resolve('electron/package.json', { paths: [DESKTOP] })
  const dir = path.dirname(pkg)
  const app = path.join(dir, 'dist', 'Electron.app')
  if (!fs.existsSync(app)) {
    console.log("dev-app: fetching Electron's prebuilt app once (pnpm --dir apps/desktop setup)…")
    execFileSync(process.execPath, [path.join(dir, 'install.js')], {
      cwd: DESKTOP,
      stdio: 'inherit',
    })
  }
  if (!fs.existsSync(app))
    throw new Error(`Electron's app is missing at ${app}; run pnpm --dir apps/desktop setup`)
  return app
}

function plist(file, key, type, value) {
  run('plutil', ['-replace', key, `-${type}`, value, file])
}

function signingIdentity(wanted, flavour, listing) {
  if (wanted) return wanted
  const name = flavour.signingIdentity
  if (!name) return '-'
  return identityHash(listing(), name) ?? '-'
}

/**
 * the requirement the dev Messages part enforces on its peer; the signed app is
 * checked against exactly it before it is installed.
 */
const devPeerRequirement = (bundleId, certHash) =>
  `identifier "${bundleId}" and certificate leaf = H"${certHash}"`

/** Is a process of this app running? (Read-only: the process list, matched as plain text.) */
function runningApp(app) {
  return run('ps', ['-axo', 'command='])
    .split('\n')
    .some((c) => c.startsWith(`${app}/Contents/`))
}

/**
 * Steps 1–3 of a build: `app` made from Electron's prebuilt app `electron` (one architecture),
 * renamed for `flavour`, its fuses set and the bundled main process in Resources/app.
 * Unsigned. scripts/release-app.cjs calls it once per architecture.
 */
const PTY_ARCHS = Object.freeze(['arm64', 'x64'])

/**
 * the node-pty files a session's host process loads, from this checkout's
 * install: its package.json, its JavaScript and both darwin prebuilds (Node-API, so they load in
 * Electron; the same in each architecture's app, so the universal merge copies them as they are).
 * `spawn-helper` gets its exec bit (the prebuilds ship without it). Signed inside out with the rest.
 */
function nodePtyFiles(src) {
  return [
    'package.json',
    'lib',
    ...PTY_ARCHS.map((a) => path.join('prebuilds', `darwin-${a}`)),
  ].map((rel) => ({ from: path.join(src, rel), rel }))
}
function copyNodePty(dest) {
  const src = path.dirname(require.resolve('node-pty/package.json', { paths: [DESKTOP] }))
  for (const { from, rel } of nodePtyFiles(src)) {
    if (!fs.existsSync(from)) throw new Error(`node-pty has no ${rel}: run pnpm install first`)
    fs.cpSync(from, path.join(dest, rel), { recursive: true })
  }
  for (const a of PTY_ARCHS)
    fs.chmodSync(path.join(dest, 'prebuilds', `darwin-${a}`, 'spawn-helper'), 0o755)
}

async function assembleApp({ flavour, origin, version, electron, app, stage }) {
  const dist = path.dirname(app)
  // 1. The main process and preload, with the flavour fixed in.
  removeOwn(stage)
  const { bundle } = require('./bundle.cjs')
  await bundle([], { outdir: stage, build: { flavour: flavour.name, origin } })

  // 2. Electron's app, renamed.
  fs.mkdirSync(dist, { recursive: true })
  removeOwn(app)
  run('ditto', [electron, app])
  const contents = path.join(app, 'Contents')
  const info = path.join(contents, 'Info.plist')
  fs.renameSync(
    path.join(contents, 'MacOS', 'Electron'),
    path.join(contents, 'MacOS', flavour.productName),
  )
  for (const [k, t, v] of plistValues(flavour, version)) plist(info, k, t, v)
  for (const k of PLIST_REMOVED) {
    try {
      run('plutil', ['-remove', k, info], { stdio: 'pipe' })
    } catch {
      // not there: nothing to remove
    }
  }
  const frameworks = path.join(contents, 'Frameworks')
  for (const h of fs.readdirSync(frameworks).filter((n) => /^Electron Helper.*\.app$/.test(n))) {
    const hinfo = path.join(frameworks, h, 'Contents', 'Info.plist')
    const id = run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', hinfo]).trim()
    plist(hinfo, 'CFBundleIdentifier', 'string', helperBundleId(id, flavour.bundleId))
  }
  // the fuses, before anything is signed.
  fuseApp(app)

  // 3. The app's own files: Resources/app (Electron loads it before its default app, removed).
  const resources = path.join(contents, 'Resources')
  fs.rmSync(path.join(resources, 'default_app.asar'), { force: true })
  // The Grover icon (the flavour's; plistValues names it) in place of Electron's.
  fs.rmSync(path.join(resources, ELECTRON_ICON), { force: true })
  fs.copyFileSync(path.join(DESKTOP, 'build', flavour.icon), path.join(resources, APP_ICON))
  const own = path.join(resources, 'app')
  fs.mkdirSync(path.join(own, 'dist'), { recursive: true })
  for (const f of ['main.js', 'preload.js', 'canvas-preload.js', 'session-host.js'])
    fs.copyFileSync(path.join(stage, f), path.join(own, 'dist', f))
  // node-pty beside the bundle, which requires it at run time.
  copyNodePty(path.join(own, 'node_modules', 'node-pty'))
  fs.cpSync(path.join(DESKTOP, 'static'), path.join(own, 'static'), { recursive: true })
  fs.writeFileSync(
    path.join(own, 'package.json'),
    `${JSON.stringify(appPackageJson(flavour, version), null, 2)}\n`,
  )
  removeOwn(stage)
}

async function build(args) {
  if (process.platform !== 'darwin') throw new Error('the Mac app builds only on a Mac')
  const has = (...p) => fs.existsSync(path.join(DESKTOP, 'node_modules', ...p))
  if (!has('esbuild') || !has('@grover', 'device-protocol') || !has('electron'))
    throw new Error('this checkout is not installed: run pnpm install at the repo root first')
  const { flavour, origin } = buildOf(args)
  const version = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8')).version
  const dist = path.join(DESKTOP, 'dist')
  const app = path.join(dist, appFolder(flavour))
  const stage = path.join(dist, `.stage-${flavour.name}`)
  const installed = path.join('/Applications', appFolder(flavour))
  if (args.install && runningApp(installed))
    throw new Error(
      `${flavour.productName} is running. Quit it (${flavour.productName} > Quit), then run this again.`,
    )

  await assembleApp({ flavour, origin, version, electron: electronApp(), app, stage })

  // 4. The Messages part, when this checkout has it, pinned to the certificate the app
  //    is signed with (none when ad hoc: then no part).
  let listed = null
  const listing = () => (listed ??= run('security', ['find-identity', '-v', '-p', 'codesigning']))
  const named = signingIdentity(args.sign, flavour, listing)
  const certHash = named === '-' ? null : certHashOf(named, listing())
  // codesign matches a name loosely; sign with the hash the part pins, so the two never differ.
  const identity = certHash ?? named
  const part = fs.existsSync(MESSAGES_PART) ? require(MESSAGES_PART) : null
  const ctx = { flavour, origin, app, repo: REPO, desktop: DESKTOP, run, certHash }
  const texts = part ? await part.buildMessagesPart(ctx) : false

  // 5. Signed: everything with one identity, then the part again with its own entitlements and
  //    the app sealed over it.
  run('xattr', ['-cr', app])
  const sign = (target, deep) =>
    run('codesign', [
      '--force',
      ...(deep ? ['--deep'] : []),
      '--timestamp=none',
      '--sign',
      identity,
      target,
    ])
  sign(app, true)
  if (texts && part.signMessagesPart) {
    await part.signMessagesPart(ctx, identity)
    sign(app, false)
  }
  run('codesign', ['--verify', '--deep', '--strict', app])
  // the app satisfies exactly the requirement its Messages part will check.
  if (texts)
    run('codesign', ['--verify', `-R=${devPeerRequirement(flavour.bundleId, certHash)}`, app])

  // 6. Installed where macOS keeps its grants (a stable path).
  let where = app
  if (args.install) {
    removeOwn(installed)
    run('ditto', [app, installed])
    where = installed
  }

  // 7. The .env lines, printed (and written only when asked).
  let env = null
  let envWritten = false
  if (flavour.name === 'dev') {
    const file = path.join(REPO, '.env')
    const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined)
    const text = read(file) ?? ''
    // What task reads below .env: ~/.config/grover-dev/.env, the
    // old ~/.config/grover/.env, then the committed defaults; the first file that sets a key wins.
    // Read here with parseEnv, not the env registry's reader: this file is exported on its own.
    const under = Object.assign(
      {},
      ...[
        path.join(REPO, '.env.example'),
        path.join(os.homedir(), '.config', 'grover', '.env'),
        path.join(os.homedir(), '.config', 'grover-dev', '.env'),
      ].map((f) => parseEnv(read(f) ?? '')),
    )
    env = envPlan(text, origin, under)
    if (args.writeEnv && env.some((l) => !l.ok)) {
      if (fs.existsSync(file)) fs.copyFileSync(file, path.join(REPO, '.env.before-dev-app'))
      fs.writeFileSync(file, applyEnv(text, env))
      envWritten = true
    }
  }
  console.log(
    `\n${nextSteps({ flavour, origin, app: where, signedWith: identity, signedName: identity === '-' ? undefined : (args.sign ?? flavour.signingIdentity), texts: !!texts, env, envWritten })}`,
  )
}

module.exports = {
  assembleApp,
  nodePtyFiles,
  run,
  removeOwn,
  USAGE,
  parseArgs,
  buildOf,
  appFolder,
  appPackageJson,
  plistValues,
  PLIST_REMOVED,
  APP_ICON,
  ELECTRON_ICON,
  helperBundleId,
  identityHash,
  certHashOf,
  devPeerRequirement,
  FUSE_SENTINEL,
  FUSE,
  DEV_FUSES,
  fuseBinary,
  setFuses,
  readFuses,
  parseEnv,
  envPlan,
  applyEnv,
  nextSteps,
  DOWNLOAD_PLACEHOLDER,
}

if (require.main === module) {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (e) {
    console.error(`dev-app: ${e.message}`)
    process.exit(2)
  }
  if (args.help) {
    console.log(USAGE)
    process.exit(0)
  }
  build(args).catch((e) => {
    console.error(`dev-app: ${e.message}`)
    process.exit(1)
  })
}
