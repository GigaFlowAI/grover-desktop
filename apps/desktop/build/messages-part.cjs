// the Messages part in the
// dev build. `scripts/dev-app.cjs` calls this file when it exists (the seam in 17-dev-build.md):
//
//   buildMessagesPart(ctx)            builds the part (build/messages/build.sh --dev <host>) and
//                                     puts it at <app>/Contents/Library/LoginItems/Grover.app;
//                                     resolves true when the app has texts
//   signMessagesPart(ctx, identity)   signs it inside out with its own entitlements and the
//                                     hardened runtime (node, the launcher, the part); dev-app.cjs
//                                     seals the app over it afterwards
//
// With the part comes the app's listener check, `Contents/Resources/listener-check.node`,
// copied in and signed with the app's identity.
//
// `ctx` is `{ flavour, origin, app, repo, desktop, run, certHash, packaging }` (build/flavour.cjs's
// flavour; `certHash` is the SHA-1 of the certificate the app is signed with, null when it is
// signed ad hoc). The dev flavour gets the part here. A release app gets it only when it is
// packaged for the command-line installer (`packaging`, scripts/release-app.cjs): the part
// is built ad hoc with the release ids and left unpinned, and the installer pins and signs it on
// the person's Mac with that Mac's own certificate. An unsigned `--platform` dev-app
// build never gets it: a release part answers only an Apple team or a pinned certificate.
//
// the dev part answers only an app signed with that one certificate (the "Grover
// Dev" identity scripts/dev-identity.sh makes): its hash goes in the part's Info.plist as
// `GroverDevCertHash`, sealed by the part's signature, and the part's peer requirement pins it. An
// ad hoc build has no certificate to pin, and an identifier alone is something any same-user
// process can claim, so it gets no part (no texts) and is told to run dev-identity.sh. macOS only;
// it builds and signs, and never opens the app, Messages or Contacts.
'use strict'

const fs = require('node:fs')
const path = require('node:path')

/** Where the part sits inside the app (electron-builder.config.cjs's `extraFiles` does the same). */
const PART_IN_APP = ['Contents', 'Library', 'LoginItems', 'Grover.app']

const partPath = (app) => path.join(app, ...PART_IN_APP)

/** Where `build/messages/build.sh --dev` leaves the part (never the release part's folder). */
const builtPart = (desktop) => path.join(desktop, 'dist', 'messages-dev', 'Grover.app')

/** Where `build/messages/build.sh` (the release ids, ad hoc) leaves the release part. */
const builtReleasePart = (desktop) => path.join(desktop, 'dist', 'messages', 'Grover.app')

/**
 * the app's check of who listens on the part's control socket, a
 * Node-API addon build.sh also makes (native/listener-check/build.sh). The app loads it from
 * `Contents/Resources/listener-check.node`; without it every listener is refused, so no texts.
 */
const builtListenerCheck = (desktop) => path.join(desktop, 'dist', 'native', 'listener-check.node')
const listenerCheckPath = (app) => path.join(app, 'Contents', 'Resources', 'listener-check.node')

/**
 * build.sh's arguments for this build, or null when the flavour gets no part. The dev part talks
 * only to the build's own origin, written as `host[:port]` (`GroverHost`). The release
 * part, only when packaged for the installer: no arguments (ad hoc, the release ids, the
 * platform host from its Info.plist).
 */
function partBuildArgs(flavour, origin, packaging = false) {
  if (flavour.name === 'release') return packaging ? [] : null
  return ['--dev', new URL(origin).host]
}

/**
 * The codesign calls that sign the part inside out: each with the hardened runtime and
 * its own entitlements, the same ones build/messages/build.sh uses for a signed part.
 */
function partSignSteps(part, identity, buildDir) {
  const ent = (name) => path.join(buildDir, 'messages', name)
  const step = (target, entitlements) => [
    '--force',
    '--options',
    'runtime',
    '--timestamp=none',
    '--entitlements',
    entitlements,
    '--sign',
    identity,
    target,
  ]
  return [
    step(path.join(part, 'Contents', 'MacOS', 'node'), ent('node.entitlements')),
    step(path.join(part, 'Contents', 'MacOS', 'Grover'), ent('launcher.entitlements')),
    step(part, ent('launcher.entitlements')),
  ]
}

/** A certificate's SHA-1, as `security find-identity` prints it and a requirement's `H"…"` takes. */
const CERT_HASH = /^[0-9A-F]{40}$/

/**
 * why this build gets no part, or null. The dev part pins the app's signing
 * certificate; signed ad hoc (or by an identity whose certificate isn't known) there is none.
 */
function partSigningProblem(certHash) {
  return typeof certHash === 'string' && CERT_HASH.test(certHash)
    ? null
    : 'texts need the "Grover Dev" signing identity, so the Messages part can tell this app from any other program: run apps/desktop/scripts/dev-identity.sh once, then run pnpm desktop:dev-app again'
}

/** the plutil call that pins the app's certificate in the copied part's Info.plist. */
function pinCertStep(part, certHash) {
  return [
    '-replace',
    'GroverDevCertHash',
    '-string',
    certHash,
    path.join(part, 'Contents', 'Info.plist'),
  ]
}

/** Why a built part can't go in this app, or null: its bundle id must be the flavour's. */
function partProblem(flavour, bundleId) {
  return bundleId === flavour.messagesBundleId
    ? null
    : `the built part is ${bundleId || 'missing its bundle id'}, not ${flavour.messagesBundleId}`
}

async function buildMessagesPart(ctx) {
  const packaging = ctx.flavour.name === 'release' && ctx.packaging === true
  const args = partBuildArgs(ctx.flavour, ctx.origin, packaging)
  if (!args) {
    console.log(
      `messages-part: no texts in a ${ctx.flavour.name} build made here (it needs the signed release or the command-line install).`,
    )
    return false
  }
  // the packaged release part is pinned on the person's Mac by the installer, not here.
  const unsigned = packaging ? null : partSigningProblem(ctx.certHash)
  if (unsigned) {
    console.log(`messages-part: no texts in this build: ${unsigned}.`)
    return false
  }
  console.log('messages-part: building the Messages part (Swift, the pinned Node, the core)…')
  const script = path.join(ctx.desktop, 'build', 'messages', 'build.sh')
  ctx.run('bash', [script, ...args], { stdio: 'inherit' })
  const built = packaging ? builtReleasePart(ctx.desktop) : builtPart(ctx.desktop)
  const info = path.join(built, 'Contents', 'Info.plist')
  const id = ctx.run('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', info]).trim()
  const problem = partProblem(ctx.flavour, id)
  if (problem) throw new Error(`messages-part: ${problem}`)
  const dest = partPath(ctx.app)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.rmSync(dest, { recursive: true, force: true })
  ctx.run('ditto', [built, dest])
  // Pinned before any signature: the part's own signature (signMessagesPart) seals it. The
  // packaged release part has no pin yet: the installer writes this Mac's.
  if (!packaging) ctx.run('plutil', pinCertStep(dest, ctx.certHash))
  // ditto fails if build.sh made no addon, so the build stops rather
  // than ship an app that refuses every listener.
  ctx.run('ditto', [builtListenerCheck(ctx.desktop), listenerCheckPath(ctx.app)])
  return true
}

/** The addon is signed with the app's identity (it loads into the app), before the app is sealed. */
function listenerSignStep(app, identity) {
  return ['--force', '--timestamp=none', '--sign', identity, listenerCheckPath(app)]
}

async function signMessagesPart(ctx, identity) {
  const part = partPath(ctx.app)
  for (const args of partSignSteps(part, identity, path.join(ctx.desktop, 'build')))
    ctx.run('codesign', args)
  ctx.run('codesign', ['--verify', '--strict', part])
  ctx.run('codesign', listenerSignStep(ctx.app, identity))
}

module.exports = {
  PART_IN_APP,
  partPath,
  builtPart,
  builtReleasePart,
  builtListenerCheck,
  listenerCheckPath,
  listenerSignStep,
  partBuildArgs,
  partSignSteps,
  partProblem,
  partSigningProblem,
  pinCertStep,
  buildMessagesPart,
  signMessagesPart,
}
