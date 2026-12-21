import { execFile } from 'node:child_process'
import type { ToJpeg } from './canvas-inputs'

// a HEIC photo becomes a
// JPEG on a Mac with the OS's own converter, `/usr/bin/sips`, as the API converts it for a box. The
// device module hands this to `canvas.inputs` only on macOS (`currentPlatform()`); elsewhere there
// is no converter and a HEIC is named as not placed. Arguments carry only the two paths; never a
// shell.

/** The longest one conversion runs. */
export const SIPS_TIMEOUT_MS = 15_000

/** The argv `sips` runs with: one file in, a JPEG out. */
export const sipsArgs = (from: string, to: string): string[] => [
  '-s',
  'format',
  'jpeg',
  from,
  '--out',
  to,
]

/** `timeoutMs`: what is left of the call's deadline; the conversion never runs past it. */
export const sipsToJpeg: ToJpeg = (from, to, timeoutMs) =>
  new Promise((done) => {
    const timeout = Math.max(1, Math.min(SIPS_TIMEOUT_MS, timeoutMs))
    execFile('/usr/bin/sips', sipsArgs(from, to), { timeout }, (error) => done(!error))
  })
