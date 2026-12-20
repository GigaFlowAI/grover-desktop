import { chmodSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { appendFile, chmod, lstat, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { IpcError } from '../../contracts/ipc'

// Each PTY's session folder: `<dir>/<ptyId>/{workspace,config}`, folders 0700 and files 0600 (or
// the plan's mode, kept to the owner), written from the plan and deleted when the PTY ends. A
// plan's path stays inside its root: an absolute path, a `..` that leaves it, or an empty one is
// refused and nothing of that plan runs. At launch every folder no live PTY owns is deleted (a
// crash or a forced quit leaves them); at quit each live one goes with its PTY.
//
// with a Grover home (`~/.grover`), a session's workspace is
// `~/.grover/sessions/<session id>/` instead, kept: never deleted at stop, at quit or by the sweep,
// and reused by the next Start of the same session. Its `canvas/` subfolder is what the channel
// sees (`folder.read`). The config folder (settings, the MCP config naming the token's variable)
// stays per PTY under `dir`, outside the home, and goes as before. A kept workspace's plan files
// are written fresh each Start (the seed is the latest canvas version) and never through a link.

export type PtyRoot = 'workspace' | 'config'

/** One PTY's folders, absolute. */
export interface PtyFolder {
  readonly id: string
  readonly root: string
  readonly workspace: string
  readonly config: string
  /** The workspace is the session's own folder in the Grover home, kept past the PTY. */
  readonly kept?: boolean
}

/** the Grover home's folder names: `~/.grover/sessions/<session>/canvas/`. */
export const GROVER_HOME_DIR = '.grover'
export const GROVER_SESSIONS_DIR = 'sessions'
export const GROVER_CANVAS_DIR = 'canvas'

/** A session id that names one folder in the Grover home (the protocol's folder session rule). */
const safeSession = (session: string): boolean => /^[A-Za-z0-9_-]{1,100}$/.test(session)

/** makes the Grover home and its sessions folder (0700) when missing; answers the latter. */
export async function ensureGroverHome(home: string): Promise<string> {
  const sessions = join(home, GROVER_SESSIONS_DIR)
  for (const d of [home, sessions]) {
    await mkdir(d, { recursive: true, mode: 0o700 })
    const st = await lstat(d)
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('the Grover home is not a folder')
    await chmod(d, 0o700)
  }
  return sessions
}

/** A real folder (made when missing, 0700), never a link. */
async function realFolder(d: string): Promise<void> {
  await mkdir(d, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'EEXIST') throw e
  })
  const st = await lstat(d)
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('a session folder is not a folder')
  await chmod(d, 0o700)
}

/** A file the plan asks for, its text already holding the real folders. */
export interface PtyFile {
  readonly root: PtyRoot
  readonly path: string
  readonly text: string
  readonly mode?: number
}

export interface PtyFolders {
  readonly dir: string
  /**
   * The PTY's folders. With a Grover home and the plan's session, the workspace is that session's
   * kept folder there (made when missing, with its `canvas/`); else a fresh one under `dir`.
   */
  create(id: string, session?: string): Promise<PtyFolder>
  /** Writes the plan's files; throws (writing nothing more) on a path that leaves its root. */
  write(folder: PtyFolder, files: readonly PtyFile[]): Promise<void>
  /** Makes the folders the given files (already inside the PTY's folder) will sit in, at 0700. */
  folderFor(files: readonly string[]): Promise<void>
  /** The absolute path of `path` inside `root`, or null when it would leave it. */
  inside(folder: PtyFolder, root: PtyRoot, path: string): string | null
  remove(id: string): Promise<void>
  /** At quit: removes the folder before anything is awaited. */
  removeNow(id: string): void
  /** Deletes every folder under `dir` that `live` doesn't name; answers how many went. */
  sweep(live: ReadonlySet<string>): number
}

/** A file's mode: 0600 by default; a plan's mode is kept to the owner's bits (0700 at most). */
export const fileMode = (mode: number | undefined): number =>
  mode === undefined ? 0o600 : (mode & 0o700) | 0o600

/** An id that names one folder directly under `dir` (no separator, no dot path). */
const safeId = (id: string): boolean => /^[A-Za-z0-9-]{1,100}$/.test(id)

export interface PtyFoldersOptions {
  /** the Grover home (`~/.grover`); none keeps every workspace per PTY, deleted at stop. */
  readonly groverHome?: string
}

export function createPtyFolders(dir: string, opts: PtyFoldersOptions = {}): PtyFolders {
  const at = (id: string): string => {
    if (!safeId(id)) throw new Error('not a PTY id')
    return join(dir, id)
  }
  const inside = (folder: PtyFolder, root: PtyRoot, path: string): string | null => {
    if (path.length === 0 || isAbsolute(path) || path.includes('\0')) return null
    const base = root === 'workspace' ? folder.workspace : folder.config
    const full = resolve(base, path)
    const rel = relative(base, full)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null
    return full.startsWith(base + sep) ? full : null
  }
  return {
    dir,
    async create(id, session) {
      const root = at(id)
      const home = opts.groverHome
      const kept = home !== undefined && session !== undefined
      if (kept && !safeSession(session)) throw new Error('not a session id')
      const workspace = kept ? join(await ensureGroverHome(home), session) : join(root, 'workspace')
      const folder: PtyFolder = {
        id,
        root,
        workspace,
        config: join(root, 'config'),
        kept,
      }
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await mkdir(root, { mode: 0o700 })
      try {
        if (kept) {
          await realFolder(workspace)
          await realFolder(join(workspace, GROVER_CANVAS_DIR))
        } else await mkdir(folder.workspace, { mode: 0o700 })
        await mkdir(folder.config, { mode: 0o700 })
        // An existing parent keeps its old mode and the umask may narrow a new one: set each.
        for (const d of [dir, root, folder.workspace, folder.config]) await chmod(d, 0o700)
      } catch (e) {
        // A refused Start leaves no PTY folder behind for the next launch's sweep.
        await rm(root, { recursive: true, force: true })
        throw e
      }
      return folder
    },
    async write(folder, files) {
      const placed = files.map((f) => ({ f, full: inside(folder, f.root, f.path) }))
      if (placed.some((p) => p.full === null)) throw new Error('a plan path leaves its folder')
      for (const { f, full } of placed) {
        const file = full as string
        await mkdir(dirname(file), { recursive: true, mode: 0o700 })
        if (folder.kept && f.root === 'workspace') {
          // A kept folder holds the last Start's files, and the agent may have put a link in
          // their place: the folder the file goes in must be the workspace's own.
          const base = await realpath(folder.workspace)
          const real = await realpath(dirname(file))
          if (real !== base && !real.startsWith(base + sep))
            throw new Error('a plan path leaves its folder')
          // Made beside it and renamed over it: a link there is replaced, never followed, and two
          // Starts of one session never refuse each other.
          const mode = fileMode(f.mode)
          const temp = join(dirname(file), `.${basename(file)}.${randomUUID()}.tmp`)
          try {
            await writeFile(temp, f.text, { mode, flag: 'wx' })
            await chmod(temp, mode)
            // A folder the agent made where a seed file goes would refuse the rename on every
            // Start: the seed's place is the seed's.
            const there = await lstat(file).catch(() => null)
            if (there?.isDirectory()) await rm(file, { recursive: true, force: true })
            await rename(temp, file)
          } catch (e) {
            await rm(temp, { force: true })
            throw e
          }
          continue
        }
        const mode = fileMode(f.mode)
        await writeFile(file, f.text, { mode, flag: 'wx' })
        await chmod(file, mode) // the umask never widens or narrows it
      }
    },
    async folderFor(files) {
      for (const file of files) await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    },
    inside,
    async remove(id) {
      await rm(at(id), { recursive: true, force: true })
    },
    removeNow(id) {
      rmSync(at(id), { recursive: true, force: true })
    },
    sweep(live) {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      chmodSync(dir, 0o700)
      let gone = 0
      for (const name of readdirSync(dir)) {
        if (live.has(name)) continue
        rmSync(join(dir, name), { recursive: true, force: true })
        gone++
      }
      return gone
    },
  }
}

/** the feed file in a PTY's config folder (the API's chat feed writes the same name; the desktop imports no session package). */
const CHAT_FILE = 'chat.md'

/**
 * appends chat lines to the session's feed file (`folder`: its PTY's, absent when the PTY is
 * not the caller's). The agent's own tools cannot reach it (the config folder is denied to them);
 * its UserPromptSubmit hook reads it. Null: appended.
 */
export async function appendChat(
  folders: PtyFolders,
  folder: PtyFolder | undefined,
  text: string,
): Promise<null | IpcError> {
  const file = folder === undefined ? null : folders.inside(folder, 'config', CHAT_FILE)
  if (!file) return { code: 'not_found' }
  try {
    await appendFile(file, text, { mode: 0o600 })
    return null
  } catch {
    return { code: 'not_found' }
  }
}
