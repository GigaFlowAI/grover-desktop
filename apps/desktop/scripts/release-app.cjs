#!/usr/bin/env node
// builds the release Grover.app for the command-line
// installer: universal (arm64 and x86_64), with the Messages part, signed ad hoc only, and zipped
// with its SHA-256. The installer (scripts/install.sh) pins and signs it on the person's own Mac
// with that Mac's certificate, so no Apple Developer account is needed. The public
// repository's release workflow runs it on a GitHub-hosted Mac; it never opens the app.
//
//   node scripts/release-app.cjs [--out <dir>]     (default: apps/desktop/dist/release)
//
//   <out>/Grover-mac.zip            the app (ditto, keeps the signatures and symlinks)
//   <out>/Grover-mac.zip.sha256     "<sha256>  Grover-mac.zip", as `shasum -a 256 -c` reads it
//
// How: Electron's prebuilt app for each architecture (fetched from Electron's own release, checked
// against its SHASUMS256.txt) is made into the release flavour by scripts/dev-app.cjs's
// assembleApp, the two are joined file by file (lipo for each Mach-O pair), the part
// (build/messages-part.cjs, packaging) and the listener check go in, and the whole is signed ad
// hoc inside out. Electron's fuses are set in both architectures and read back.
'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { flavourNamed } = require('../build/flavour.cjs')
const { assembleApp, run, removeOwn, fuseBinary, readFuses, DEV_FUSES } = require('./dev-app.cjs')

const DESKTOP = path.join(__dirname, '..')
const REPO = path.join(DESKTOP, '..', '..')
const ZIP = 'Grover-mac.zip'
const ARCHS = Object.freeze(['arm64', 'x64'])
const USAGE = 'Usage: node scripts/release-app.cjs [--out <dir>]'

// ── Pure parts (build/release-app.rules.spec.ts) ──

function parseArgs(argv) {
  const o = { out: path.join(DESKTOP, 'dist', 'release'), help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') continue
    else if (a === '--out') o.out = argv[++i] ?? ''
    else if (a === '--help' || a === '-h') o.help = true
    else throw new Error(`unknown option ${a}\n${USAGE}`)
  }
  if (!o.out) throw new Error('--out needs a folder')
  o.out = path.resolve(o.out)
  return o
}

/** Electron's own release files for a version and architecture. */
function electronAsset(version, arch) {
  const base = `https://github.com/electron/electron/releases/download/v${version}`
  return {
    file: `electron-v${version}-darwin-${arch}.zip`,
    url: `${base}/electron-v${version}-darwin-${arch}.zip`,
    sums: `${base}/SHASUMS256.txt`,
  }
}

/** The SHA-256 a SHASUMS256.txt lists for `file` (`<hex> *<file>` or `<hex>  <file>`), or null. */
function shaFor(sums, file) {
  for (const line of sums.split('\n')) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line.trim())
    if (m && m[2] === file) return m[1]
  }
  return null
}

/** The `.sha256` file's line for the zip, as `shasum -a 256 -c` reads it. */
const checksumLine = (sha, file) => `${sha}  ${file}\n`

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

/** Mach-O (thin, 64-bit little-endian) or a fat/universal binary, by its first four bytes. */
function isMachO(buf) {
  if (buf.length < 4) return false
  const m = buf.readUInt32BE(0)
  return (
    m === 0xcffaedfe || m === 0xcefaedfe || m === 0xcafebabe || m === 0xcafebabf || m === 0xfeedfacf
  )
}

/**
 * Files Electron ships for one architecture only (its V8 snapshot is named by architecture). Any
 * other file found in only one of the two apps stops the build: the two must be the same app.
 */
const ONE_ARCH_ONLY = /(?:^|\/)v8_context_snapshot\.(?:arm64|x86_64)\.bin$/

/** Every path under `dir` (relative, posix), with its kind: 'dir', 'link' or 'file'. */
function walk(dir) {
  const out = new Map()
  const visit = (rel) => {
    const abs = path.join(dir, rel)
    const st = fs.lstatSync(abs)
    const kind = st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : 'file'
    if (rel) out.set(rel, kind)
    if (kind === 'dir') for (const n of fs.readdirSync(abs).sort()) visit(rel ? `${rel}/${n}` : n)
  }
  visit('')
  return out
}

/**
 * joins two builds of the same app, one per architecture, into `out`: a file the same in
 * both is copied, a Mach-O pair is joined by `lipo(a, b, dest)`, a symlink must point the same
 * way in both, and a file in only one is copied only when it is a per-architecture file Electron
 * names so. Anything else throws. Returns what it did, for the build log and the spec.
 */
function mergeUniversal(a, b, out, lipo) {
  const ta = walk(a)
  const tb = walk(b)
  const done = { same: 0, joined: [], oneArch: [] }
  const all = [...new Set([...ta.keys(), ...tb.keys()])].sort()
  fs.mkdirSync(out, { recursive: true })
  for (const rel of all) {
    const ka = ta.get(rel)
    const kb = tb.get(rel)
    const dest = path.join(out, rel)
    if (!ka || !kb) {
      if (!ONE_ARCH_ONLY.test(rel)) throw new Error(`only one architecture has ${rel}`)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(path.join(ka ? a : b, rel), dest)
      done.oneArch.push(rel)
      continue
    }
    if (ka !== kb) throw new Error(`${rel} is a ${ka} in one build and a ${kb} in the other`)
    if (ka === 'dir') {
      fs.mkdirSync(dest, { recursive: true })
      continue
    }
    if (ka === 'link') {
      const la = fs.readlinkSync(path.join(a, rel))
      if (la !== fs.readlinkSync(path.join(b, rel))) throw new Error(`${rel} links differently`)
      fs.symlinkSync(la, dest)
      continue
    }
    const fa = fs.readFileSync(path.join(a, rel))
    const fb = fs.readFileSync(path.join(b, rel))
    const mode = fs.statSync(path.join(a, rel)).mode & 0o777
    if (fa.equals(fb)) {
      fs.writeFileSync(dest, fa, { mode })
      done.same++
    } else if (isMachO(fa) && isMachO(fb)) {
      lipo(path.join(a, rel), path.join(b, rel), dest)
      fs.chmodSync(dest, mode)
      done.joined.push(rel)
    } else throw new Error(`${rel} differs between the architectures and isn't a Mach-O`)
  }
  return done
}

/** every fuse wire (one per architecture) holds the release's fuses. */
function fusesProblem(wires, wantWires) {
  if (wires.length !== wantWires) return `expected ${wantWires} fuse wires, found ${wires.length}`
  for (const w of wires)
    for (const [name, on] of Object.entries(DEV_FUSES))
      if (w[name] !== on) return `fuse ${name} is ${String(w[name])}, not ${on}`
  return null
}

// ── The build (macOS only) ──

function fetchElectron(version, arch, cache) {
  const a = electronAsset(version, arch)
  fs.mkdirSync(cache, { recursive: true })
  const sumsFile = path.join(cache, `SHASUMS256-${version}.txt`)
  if (!fs.existsSync(sumsFile)) run('curl', ['-fsSL', '-o', sumsFile, a.sums])
  const want = shaFor(fs.readFileSync(sumsFile, 'utf8'), a.file)
  if (!want) throw new Error(`Electron's SHASUMS256.txt doesn't list ${a.file}`)
  const zip = path.join(cache, a.file)
  if (!fs.existsSync(zip) || sha256(fs.readFileSync(zip)) !== want)
    run('curl', ['-fsSL', '-o', zip, a.url], { stdio: 'inherit' })
  if (sha256(fs.readFileSync(zip)) !== want) throw new Error(`${a.file} doesn't match its checksum`)
  const dir = path.join(cache, `electron-${version}-${arch}`)
  fs.rmSync(dir, { recursive: true, force: true })
  run('ditto', ['-x', '-k', zip, dir])
  return path.join(dir, 'Electron.app')
}

async function build(args) {
  if (process.platform !== 'darwin') throw new Error('the Mac app builds only on a Mac')
  const flavour = flavourNamed('release')
  const origin = flavour.origin
  const version = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8')).version
  const electronVersion = JSON.parse(
    fs.readFileSync(require.resolve('electron/package.json', { paths: [DESKTOP] }), 'utf8'),
  ).version
  const dist = path.join(DESKTOP, 'dist')
  const work = path.join(dist, 'release-work')
  fs.rmSync(work, { recursive: true, force: true })

  // 1. One app per architecture, the release flavour (it talks only to the platform).
  const built = {}
  for (const arch of ARCHS) {
    console.log(`release-app: Electron ${electronVersion} for ${arch}…`)
    const electron = fetchElectron(electronVersion, arch, path.join(dist, 'electron-cache'))
    const app = path.join(work, arch, `${flavour.productName}.app`)
    await assembleApp({
      flavour,
      origin,
      version,
      electron,
      app,
      stage: path.join(dist, `.stage-release-${arch}`),
    })
    built[arch] = app
  }

  // 2. Joined into one universal app.
  const app = path.join(dist, `${flavour.productName}.app`)
  removeOwn(app)
  const merged = mergeUniversal(built.arm64, built.x64, app, (a, b, dest) =>
    run('lipo', ['-create', a, b, '-output', dest]),
  )
  console.log(
    `release-app: joined ${merged.joined.length} Mach-O files, ${merged.same} the same, one-architecture: ${merged.oneArch.join(', ')}`,
  )
  fs.rmSync(work, { recursive: true, force: true })
  const problem = fusesProblem(readFuses(fs.readFileSync(fuseBinary(app))), ARCHS.length)
  if (problem) throw new Error(`Electron's fuses: ${problem}`)

  // 3. The Messages part and the listener check (unpinned: the installer pins them).
  const part = require('../build/messages-part.cjs')
  const ctx = {
    flavour,
    origin,
    app,
    repo: REPO,
    desktop: DESKTOP,
    run,
    certHash: null,
    packaging: true,
  }
  if (!(await part.buildMessagesPart(ctx))) throw new Error('the Messages part was not built')

  // 4. Signed ad hoc, inside out: everything, then the part with its own entitlements, then the
  //    app sealed over it. Only so it verifies; the installer signs it again on the person's Mac.
  run('xattr', ['-cr', app])
  run('codesign', ['--force', '--deep', '--timestamp=none', '--sign', '-', app])
  await part.signMessagesPart(ctx, '-')
  run('codesign', ['--force', '--timestamp=none', '--sign', '-', app])
  run('codesign', ['--verify', '--deep', '--strict', app])
  const exe = path.join(app, 'Contents', 'MacOS', flavour.productName)
  const archs = run('lipo', ['-archs', exe]).trim().split(/\s+/).sort()
  if (archs.join(' ') !== 'arm64 x86_64')
    throw new Error(`the app is ${archs.join(' ')}, not universal`)

  // 5. Zipped, with its checksum.
  fs.mkdirSync(args.out, { recursive: true })
  const zip = path.join(args.out, ZIP)
  fs.rmSync(zip, { force: true })
  run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip])
  const sha = sha256(fs.readFileSync(zip))
  fs.writeFileSync(`${zip}.sha256`, checksumLine(sha, ZIP))
  console.log(`release-app: ${zip}\nrelease-app: sha256 ${sha}`)
}

module.exports = {
  USAGE,
  ZIP,
  ARCHS,
  ONE_ARCH_ONLY,
  parseArgs,
  electronAsset,
  shaFor,
  checksumLine,
  isMachO,
  mergeUniversal,
  fusesProblem,
}

if (require.main === module) {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (e) {
    console.error(`release-app: ${e.message}`)
    process.exit(2)
  }
  if (args.help) {
    console.log(USAGE)
    process.exit(0)
  }
  build(args).catch((e) => {
    console.error(`release-app: ${e.message}`)
    process.exit(1)
  })
}
