import { chmodSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

// Each PTY's session folder: `<dir>/<ptyId>/{workspace,config}`, folders 0700 and files 0600 (or
// the plan's mode, kept to the owner), written from the plan and deleted when the PTY ends. A
// plan's path stays inside its root: an absolute path, a `..` that leaves it, or an empty one is
// refused and nothing of that plan runs. At launch every folder no live PTY owns is deleted (a
// crash or a forced quit leaves them); at quit each live one goes with its PTY.

export type PtyRoot = 'workspace' | 'config'

/** One PTY's folders, absolute. */
export interface PtyFolder {
  readonly id: string
  readonly root: string
  readonly workspace: string
  readonly config: string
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
  create(id: string): Promise<PtyFolder>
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

export function createPtyFolders(dir: string): PtyFolders {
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
    async create(id) {
      const root = at(id)
      const folder = { id, root, workspace: join(root, 'workspace'), config: join(root, 'config') }
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await mkdir(root, { mode: 0o700 })
      await mkdir(folder.workspace, { mode: 0o700 })
      await mkdir(folder.config, { mode: 0o700 })
      // An existing parent keeps its old mode and the umask may narrow a new one: set each.
      for (const d of [dir, root, folder.workspace, folder.config]) await chmod(d, 0o700)
      return folder
    },
    async write(folder, files) {
      const placed = files.map((f) => ({ f, full: inside(folder, f.root, f.path) }))
      if (placed.some((p) => p.full === null)) throw new Error('a plan path leaves its folder')
      for (const { f, full } of placed) {
        const file = full as string
        await mkdir(dirname(file), { recursive: true, mode: 0o700 })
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
