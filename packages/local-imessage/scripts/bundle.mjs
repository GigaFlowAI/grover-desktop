#!/usr/bin/env node
// desktop-removable: the core is bundled into the desktop app's Messages part
// the core as one file for the Grover
// desktop app's Messages part. esbuild bundles src/main.ts into `<out>` (default `dist/core.js`),
// inlining @grover/device-protocol (from its source, by this package's tsconfig paths) and zod;
// Node's own modules (`node:sqlite` among them) stay imports. The desktop's mac build
// (`apps/desktop/build/messages/build.sh`) puts it at `LoginItems/Grover.app/Contents/Resources/core.js`.
//
//   node packages/local-imessage/scripts/bundle.mjs [out-file]         the release core
//   node packages/local-imessage/scripts/bundle.mjs --dev [out-file]   the dev build's core: its
//        folder is `Grover (Dev)` (src/support.ts), never the release build's
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const dev = args[0] === '--dev'
if (dev) args.shift()
const out = path.resolve(args[0] ?? path.join(root, 'dist/core.js'))
mkdirSync(path.dirname(out), { recursive: true })

await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/main.ts'],
  outfile: out,
  tsconfig: path.join(root, 'tsconfig.json'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  // The part's pinned Node is 22.14 or later (`node:sqlite` without a flag, `--disable-sigusr1`).
  target: 'node22.14',
  legalComments: 'none',
  ...(dev ? { define: { __GROVER_MESSAGES_FOLDER__: JSON.stringify('Grover (Dev)') } } : {}),
  logLevel: 'warning',
})
console.log(`Bundled the core: ${out}`)
