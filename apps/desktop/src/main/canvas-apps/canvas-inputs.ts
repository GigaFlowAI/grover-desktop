import { randomBytes } from 'node:crypto'
import { chmod, lstat, mkdir, realpath, rename, rm, rmdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  CANVAS_INPUTS_INPUTS,
  CANVAS_INPUTS_LIMITS,
  canvasInputsResult,
  isCanvasInputsMethod,
  type CanvasInputsAnswer,
  type CanvasInputsCall,
  type CanvasInputsFailureCode,
  type InputFile,
} from '@grover/device-protocol'
import type { Log } from '../compose'
import type { FileLinks } from './canvas-archive'

// the server places an ask's chat files in a shared agent session's folder on this computer, as the API
// places them in a box, so Claude Code reads them with its own `Read` at the same paths:
//
//   where      `inputs/<ask>/<name>` under the session's folder (`~/.grover/sessions/<id>/`, the
//              parent of the live PTY's `canvas/`, `rootOf`); nothing outside `inputs/`. `inputs/`
//              and each ask folder are real folders (a link in their place refuses that file or the
//              whole call), made 0700; each file 0644, written whole (downloaded beside it, then
//              renamed over it: a link planted at its name is replaced, never followed).
//   bytes      each downloaded by the desktop itself through its presigned link (`canvas-archive.ts`,
//              the bucket host only); the server never carries them.
//   HEIC       turned into a JPEG with the OS's own converter (`sips` on macOS); where there
//              is none that file fails and the server names it (T3d).
//   removed    a deleted message's (or a dropped ask's) files taken out, and an ask folder left empty.
//   timed      one call answers within `CANVAS_INPUTS_LIMITS.deadlineMs` with what it placed; the
//              rest is `failed`, for the server to try at the next ask.
//
// Whether the session may get these files (its chat's, the asker's) is the server's, checked before
// any call. Nothing here logs a name, a path, a link or a byte.

export type CanvasInputsResult = ReturnType<typeof canvasInputsResult>

export interface CanvasInputs {
  /** One `canvas_inputs` call; never throws, answers within the deadline. */
  call(name: string, args: Readonly<Record<string, unknown>>): Promise<CanvasInputsResult>
}

/** turns the file at `from` into a JPEG at `to`; false when it can't. */
export type ToJpeg = (from: string, to: string, timeoutMs: number) => Promise<boolean>

export interface CanvasInputsDeps {
  /** The session's `canvas/` folder (absolute) while it runs here for the bound account, else null. */
  readonly canvasOf: (session: string) => string | null
  readonly links: FileLinks
  /** the OS's converter; null where there is none (that file fails). */
  readonly toJpeg: ToJpeg | null
  readonly deadlineMs?: number
  readonly log?: Log
}

/** the session folder's inputs folder. */
export const INPUTS_DIR = 'inputs'

class Refused extends Error {
  constructor(readonly code: CanvasInputsFailureCode) {
    super(code)
  }
}

const fail = (code: CanvasInputsFailureCode): CanvasInputsResult =>
  canvasInputsResult({ code }, true)

/** A real folder at `dir` (made 0700 when missing), never a link: true, else false. */
async function realFolder(dir: string): Promise<boolean> {
  await mkdir(dir, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'EEXIST') throw e
  })
  const st = await lstat(dir)
  if (st.isSymbolicLink() || !st.isDirectory()) return false
  await chmod(dir, 0o700)
  return true
}

/**
 * The session's folder (the live PTY's `canvas/` parent), resolved: a real folder, never a link,
 * or `no_folder`.
 */
async function sessionFolder(deps: CanvasInputsDeps, session: string): Promise<string> {
  const canvas = deps.canvasOf(session)
  if (!canvas) throw new Refused('no_folder')
  const root = dirname(canvas)
  const st = await lstat(root).catch(() => null)
  if (!st || st.isSymbolicLink() || !st.isDirectory()) throw new Refused('no_folder')
  // Its own name is no link (a link higher up, as macOS's /var, is the system's own).
  const parent = await realpath(dirname(root)).catch(() => null)
  const real = await realpath(root).catch(() => null)
  if (!parent || real !== join(parent, basename(root))) throw new Refused('no_folder')
  return real
}

export function createCanvasInputs(deps: CanvasInputsDeps): CanvasInputs {
  const deadlineMs = deps.deadlineMs ?? CANVAS_INPUTS_LIMITS.deadlineMs

  /**
   * One file taken out, then its ask folder if it is empty: true once it is gone (a missing one
   * is), false when it is still there (its folder a link, or the removal failed), to be tried again.
   */
  async function takeOut(inputs: string, f: InputFile): Promise<boolean> {
    const ask = join(inputs, f.ask)
    const st = await lstat(ask).catch((e: NodeJS.ErrnoException) =>
      e.code === 'ENOENT' ? null : e,
    )
    if (st === null) return true
    if (st instanceof Error || st.isSymbolicLink() || !st.isDirectory()) return false
    const file = join(ask, f.name)
    const kind = await lstat(file).catch(() => null)
    if (kind?.isDirectory()) return false
    await rm(file, { force: true }).catch(() => undefined)
    const gone = await lstat(file).then(
      () => false,
      (e: NodeJS.ErrnoException) => e.code === 'ENOENT',
    )
    await rmdir(ask).catch(() => undefined)
    return gone
  }

  /** One file placed whole at `inputs/<ask>/<name>`, 0644; false when it could not be. */
  async function placeOne(
    inputs: string,
    p: CanvasInputsCall['place'][number],
    left: () => number,
  ): Promise<boolean> {
    if (left() <= 0) return false
    const ask = join(inputs, p.ask)
    if (!(await realFolder(ask).catch(() => false))) return false
    const tag = randomBytes(6).toString('hex')
    const got = join(ask, `.${p.name}.in-${tag}`)
    const made = join(ask, `.${p.name}.jpeg-${tag}`)
    try {
      const d = await deps.links.download(p.file, got, { deadlineMs: left() })
      if (!d.ok) return false
      let ready = got
      if (p.convert === 'jpeg') {
        if (
          !deps.toJpeg ||
          left() <= 0 ||
          !(await deps.toJpeg(got, made, left()).catch(() => false))
        )
          return false
        const st = await lstat(made).catch(() => null)
        if (!st?.isFile()) return false
        ready = made
      }
      // Past the deadline the answer may already be lost: nothing lands that it would not name.
      if (left() <= 0) return false
      await chmod(ready, 0o644)
      await rename(ready, join(ask, p.name))
      return true
    } catch {
      return false
    } finally {
      await rm(got, { force: true }).catch(() => undefined)
      await rm(made, { force: true }).catch(() => undefined)
    }
  }

  async function run(args: Readonly<Record<string, unknown>>, started: number) {
    const a = CANVAS_INPUTS_INPUTS.canvas_inputs.safeParse(args)
    if (!a.success) throw new Refused('invalid')
    const root = await sessionFolder(deps, a.data.session)
    const inputs = join(root, INPUTS_DIR)
    if (!(await realFolder(inputs).catch(() => false))) throw new Refused('no_folder')
    const left = () => deadlineMs - (Date.now() - started)
    const answer: { -readonly [K in keyof CanvasInputsAnswer]: InputFile[] } = {
      placed: [],
      failed: [],
      removed: [],
    }
    for (const f of a.data.remove)
      if (await takeOut(inputs, f).catch(() => false))
        answer.removed.push({ ask: f.ask, name: f.name })
    for (const p of a.data.place) {
      const ok = await placeOne(inputs, p, left)
      answer[ok ? 'placed' : 'failed'].push({ ask: p.ask, name: p.name })
    }
    return canvasInputsResult(answer)
  }

  return {
    async call(name, args) {
      if (!isCanvasInputsMethod(name)) return fail('invalid')
      const started = Date.now()
      try {
        return await run(args, started)
      } catch (e) {
        if (e instanceof Refused) return fail(e.code)
        deps.log?.('canvas_inputs_failed')
        return fail('failed')
      }
    },
  }
}
