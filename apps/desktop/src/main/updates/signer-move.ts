import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { cleanEnv } from './update-run'

// an Apple-signed Grover dragged from the dmg over a "Grover
// Local" install finds what macOS kept for the old signer: grants that look on and don't apply, and
// the texts part's Keychain item, which the new part can neither read nor replace. install.sh clears
// them when it does the move; here the app does, with the same functions (`update.sh move`), before
// the texts part is registered. The script decides, and does it once per Mac. No Electron.

export interface SignerMoveOptions {
  /** `Contents/Resources`. */
  readonly resources: string
  /** The folder Grover.app is in. */
  readonly dir: string
  /** The updater's own folder (update-run.ts). */
  readonly state: string
  readonly inApplications: boolean
  /** Specs only: stand-ins for macOS's tools. */
  readonly env?: Readonly<Record<string, string>>
}

/** Longer than macOS's own tools take; texts start after it, whatever happened. */
export const SIGNER_MOVE_MS = 60_000

/** Resolves when there is nothing (more) to clear; never rejects. `true`: something was cleared. */
export function settleSigner(o: SignerMoveOptions): Promise<boolean> {
  // Only the sign job writes update.json, and one run settles it for good.
  if (!o.inApplications || !existsSync(join(o.resources, 'update.json')))
    return Promise.resolve(false)
  if (existsSync(join(o.state, 'moved'))) return Promise.resolve(false)
  return new Promise((resolve) => {
    execFile(
      '/bin/sh',
      [join(o.resources, 'update', 'update.sh'), ...['move', '--dir', o.dir, '--state', o.state]],
      { cwd: '/', env: { ...cleanEnv(), ...o.env }, timeout: SIGNER_MOVE_MS },
      (error, stdout) => resolve(!error && /^moved$/m.test(stdout)),
    )
  })
}
