#!/usr/bin/env node
// the Electron rebuild step for node-pty.
//
//   pnpm --filter @grover/desktop pty:rebuild [--arch arm64|x64]
//
// node-pty is pinned in package.json (an optional dependency: its install compiles only where no
// prebuild fits, and a machine that can't compile skips it instead of failing the whole install).
// Its install builds, or picks a prebuild, against Node. This step rebuilds it against Electron's
// headers for the app's Electron and the given architecture, into node_modules/node-pty/build/
// Release (which node-pty loads before its prebuilds), so the app's host processes load a binary
// made for the runtime that runs them. node-pty is a Node-API module, so a Node build also loads in
// Electron; the rebuild removes the doubt for a dev run (`pnpm dev` loads node_modules' node-pty).
// The release app carries node-pty's darwin prebuilds (scripts/dev-app.cjs `nodePtyFiles`).
'use strict'

const path = require('node:path')
const { spawnSync } = require('node:child_process')

const DESKTOP = path.join(__dirname, '..')
const ARCHS = Object.freeze(['arm64', 'x64'])
const ELECTRON_HEADERS = 'https://electronjs.org/headers'
const USAGE = 'Usage: node scripts/pty-rebuild.cjs [--arch arm64|x64]'

/** `--arch` (default: this machine's). */
function parseArgs(argv, hostArch = process.arch) {
  const o = { arch: hostArch }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--') continue
    else if (a === '--arch') o.arch = argv[++i] ?? ''
    else throw new Error(`unknown option ${a}\n${USAGE}`)
  }
  if (!ARCHS.includes(o.arch)) throw new Error(`--arch must be one of ${ARCHS.join(', ')}`)
  return o
}

/** node-gyp's arguments for node-pty against this Electron's headers, for one architecture. */
function rebuildArgs(electronVersion, arch) {
  if (!/^\d+\.\d+\.\d+/.test(electronVersion)) throw new Error(`not a version: ${electronVersion}`)
  return [
    'rebuild',
    '--release',
    '--runtime=electron',
    `--target=${electronVersion}`,
    `--arch=${arch}`,
    `--dist-url=${ELECTRON_HEADERS}`,
  ]
}

/** node-gyp: the one a package manager names, else the one npm ships beside this Node. */
function nodeGyp(env = process.env, execPath = process.execPath) {
  if (env.npm_config_node_gyp) return env.npm_config_node_gyp
  return path.join(
    path.dirname(execPath),
    '..',
    'lib',
    'node_modules',
    'npm',
    'node_modules',
    'node-gyp',
    'bin',
    'node-gyp.js',
  )
}

function main(argv) {
  const { arch } = parseArgs(argv)
  const electron = require(require.resolve('electron/package.json', { paths: [DESKTOP] })).version
  const pty = path.dirname(require.resolve('node-pty/package.json', { paths: [DESKTOP] }))
  console.log(`pty-rebuild: node-pty for Electron ${electron} (${arch}) in ${pty}`)
  const r = spawnSync(process.execPath, [nodeGyp(), ...rebuildArgs(electron, arch)], {
    cwd: pty,
    stdio: 'inherit',
  })
  if (r.status !== 0) throw new Error(`node-gyp failed (exit ${r.status ?? r.signal})`)
}

module.exports = { ARCHS, ELECTRON_HEADERS, USAGE, parseArgs, rebuildArgs, nodeGyp }

if (require.main === module) {
  try {
    main(process.argv.slice(2))
  } catch (e) {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  }
}
