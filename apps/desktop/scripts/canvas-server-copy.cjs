// a Mac runs the box's own canvas server.
// `canvas-server.cjs` and its listen preload have one source, the box template; the desktop's
// build (scripts/bundle.cjs, for a whole app) copies them as they are, never bundled or rewritten,
// into `<outdir>/canvas-server/`. `build/canvas-server-bundle.spec.ts` holds the copies
// byte-identical to the template's.
'use strict'

const { copyFileSync, existsSync, mkdirSync } = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
/** The one source: the box template. */
const CANVAS_SERVER_SOURCE = path.join(root, '..', '..', 'packages', 'session-host', 'template')
/** The files copied: the server and the listen preload it loads from beside itself. */
const CANVAS_SERVER_FILES = ['canvas-server.cjs', 'canvas-listen.cjs']
/** Their folder in the output (`dist/canvas-server/`). */
const CANVAS_SERVER_DIR = 'canvas-server'

/**
 * Copies the canvas server's files into `<outdir>/canvas-server/`; returns the copies' paths. A
 * tree without the template (the desktop's open-source export) has nothing to copy: none.
 */
function copyCanvasServer(outdir) {
  if (!existsSync(CANVAS_SERVER_SOURCE)) {
    console.log('bundle: no canvas server template in this tree; not copied')
    return []
  }
  const dest = path.join(path.resolve(root, outdir), CANVAS_SERVER_DIR)
  mkdirSync(dest, { recursive: true })
  return CANVAS_SERVER_FILES.map((f) => {
    copyFileSync(path.join(CANVAS_SERVER_SOURCE, f), path.join(dest, f))
    return path.join(dest, f)
  })
}

module.exports = { copyCanvasServer, CANVAS_SERVER_SOURCE, CANVAS_SERVER_FILES, CANVAS_SERVER_DIR }
