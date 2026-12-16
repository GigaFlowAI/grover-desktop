// the two flavours of the Mac app. A flavour is
// fixed when the app is built (`scripts/bundle.cjs` defines it into the main process), never read
// from a link, the environment or a setting at run time. Pure data and pure checks: the main
// process, the build script and the specs read this one file.
'use strict'

/** the only origin a release build talks to: the Grover platform. */
const PLATFORM_ORIGIN = 'https://app.trygrover.ai'

/** the dev build's default origin: local dev served as the platform host. */
const DEV_ORIGIN = 'http://app.localhost:3000'

const FLAVOURS = Object.freeze({
  release: Object.freeze({
    name: 'release',
    productName: 'Grover',
    bundleId: 'ai.trygrover.desktop',
    messagesBundleId: 'ai.trygrover.desktop.messages',
    scheme: 'grover',
    origin: PLATFORM_ORIGIN,
    // `~/Library/Application Support/<supportFolder>`: Electron's userData follows productName.
    supportFolder: 'Grover',
    // Electron keeps safeStorage's key under "<app name> Safe Storage"; the Messages part keeps
    // its tokens under its own bundle id.
    keychainServices: Object.freeze(['Grover Safe Storage', 'ai.trygrover.desktop.messages']),
    // The release is signed on the release runner, never by this script's identity.
    signingIdentity: null,
    // The app's and the texts part's icon, under build/ (scripts/brand/sync.cjs writes it).
    icon: 'icon.icns',
  }),
  dev: Object.freeze({
    name: 'dev',
    productName: 'Grover (Dev)',
    bundleId: 'ai.trygrover.desktop.dev',
    messagesBundleId: 'ai.trygrover.desktop.dev.messages',
    scheme: 'grover-dev',
    origin: DEV_ORIGIN,
    supportFolder: 'Grover (Dev)',
    keychainServices: Object.freeze([
      'Grover (Dev) Safe Storage',
      'ai.trygrover.desktop.dev.messages',
    ]),
    // `scripts/dev-identity.sh` makes it once; without it the build is signed ad hoc.
    signingIdentity: 'Grover Dev',
    // The same icon with the dev build's amber band, so the two are told apart.
    icon: 'icon-dev.icns',
  }),
})

/** The flavour called `name`; anything else is a build bug, so it throws. */
function flavourNamed(name) {
  const f = Object.prototype.hasOwnProperty.call(FLAVOURS, name) ? FLAVOURS[name] : undefined
  if (!f) throw new Error(`unknown flavour: ${String(name)} (release or dev)`)
  return f
}

/** `scheme://host[:port]` of a URL, or null. */
function originOf(url) {
  try {
    const o = new URL(url).origin
    return o === 'null' ? null : o
  } catch {
    return null
  }
}

/** A host on this computer: `localhost`, `*.localhost` or `127.0.0.1`. */
function isLocalHost(hostname) {
  const h = hostname.toLowerCase()
  return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1'
}

/**
 * the release lock: a release build accepts only the Grover platform; a dev build only a
 * host on this computer over plain http. Anything else is refused.
 */
function originAllowed(flavour, url) {
  const o = originOf(url)
  if (!o) return false
  if (flavour.name === 'release') return o === PLATFORM_ORIGIN
  const u = new URL(o)
  return u.protocol === 'http:' && isLocalHost(u.hostname)
}

/** The origin a build is fixed to: the flavour's own, or `wanted` if the flavour allows it. */
function buildOrigin(flavour, wanted) {
  const o = wanted ? originOf(wanted) : flavour.origin
  if (!o || !originAllowed(flavour, o)) {
    const allowed =
      flavour.name === 'release'
        ? PLATFORM_ORIGIN
        : 'http://localhost, http://*.localhost or http://127.0.0.1 (any port)'
    throw new Error(`a ${flavour.name} build can't use ${String(wanted)}: it takes only ${allowed}`)
  }
  return o
}

module.exports = {
  PLATFORM_ORIGIN,
  DEV_ORIGIN,
  FLAVOURS,
  flavourNamed,
  originAllowed,
  buildOrigin,
  isLocalHost,
}
