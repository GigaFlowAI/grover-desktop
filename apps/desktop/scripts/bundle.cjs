#!/usr/bin/env node
// `pnpm bundle`. esbuild bundles the main process and the
// preload into dist/ (electron-builder's input). Never named `build`, so the root's
// `pnpm build` skips this package. Entries that don't exist yet are skipped;
// name entries on the command line to bundle those instead: `node scripts/bundle.cjs src/x.ts`.
'use strict'

const { existsSync } = require('node:fs')
const path = require('node:path')
const esbuild = require('esbuild')

const root = path.join(__dirname, '..')
// the canvas tab's own preload, `canvas-preload.js`, beside the app's.
// `session-host.js`, the entry of each session's utilityProcess.
const DEFAULT_ENTRIES = {
  main: 'src/main/index.ts',
  preload: 'src/preload/index.ts',
  'canvas-preload': 'src/preload/canvas.ts',
  'session-host': 'src/main/session-host/host-entry.ts',
}

/**
 * never bundled. `electron` is the runtime's own; `node-pty` is a native
 * module, required at run time from `node_modules/node-pty` (unpacked from the asar), and only by
 * `session-host.js`.
 */
const EXTERNAL = ['electron', 'node-pty']

/** The entries to bundle: those named, else the default ones that exist. */
function entries(argv, exists = (p) => existsSync(path.join(root, p))) {
  if (argv.length > 0) return Object.fromEntries(argv.map((a) => [path.basename(a, '.ts'), a]))
  return Object.fromEntries(Object.entries(DEFAULT_ENTRIES).filter(([, p]) => exists(p)))
}

/**
 * the build constants of a flavour, fixed into the main process. Without a
 * flavour the bundle defines none, and the app reads that as the release flavour.
 */
function defines(build) {
  if (!build) return {}
  return {
    __GROVER_FLAVOUR__: JSON.stringify(build.flavour),
    __GROVER_ORIGIN__: JSON.stringify(build.origin),
  }
}

/** `build`: `{ flavour, origin }` for a packaged app (scripts/dev-app.cjs); `outdir`: dist/. */
async function bundle(argv, opts = {}) {
  const entryPoints = entries(argv)
  if (Object.keys(entryPoints).length === 0) {
    console.log('bundle: no entry points yet; nothing to do')
    return
  }
  await esbuild.build({
    absWorkingDir: root,
    entryPoints,
    outdir: opts.outdir ?? 'dist',
    define: defines(opts.build),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    sourcemap: true,
    external: EXTERNAL,
    // `@grover/device-protocol` (and, for LocalHost, `@grover/agent-session` and
    // `@grover/session-host`) are bundled from their source (their `source` export), so the desktop
    // never needs a package built first; `module` is esbuild's default, kept.
    conditions: ['source', 'module'],
    // @xterm/headless names a "module" entry it doesn't ship: "main" first (session-host.js).
    mainFields: ['main', 'module'],
    logLevel: 'info',
  })
}

module.exports = { entries, bundle, defines, DEFAULT_ENTRIES, EXTERNAL }

if (require.main === module) {
  bundle(process.argv.slice(2)).catch((e) => {
    console.error(e)
    process.exit(1)
  })
}
