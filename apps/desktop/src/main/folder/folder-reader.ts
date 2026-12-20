import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import {
  CANVAS_GITIGNORE_MAX_BYTES,
  CANVAS_HIDDEN_NAMES,
  canvasEntries,
  canvasReadable,
  FOLDER_INPUTS,
  FOLDER_LIMITS,
  folderPath,
  folderResult,
  gitignoreRules,
  ignored,
  type GitignoreFile,
  isFolderMethod,
  type FolderAnswer,
  type FolderEntry,
  type FolderFailureCode,
} from '@grover/device-protocol'
import type { Log } from '../compose'

// `folder.read`, the server's read of an agent
// session's working folder on this computer. A machine power only: it lists the folder and reads one
// file; whether the session may be read (its host shared it) is the server's, checked before any
// call. Here every call is:
//
//   confined   the folder `rootOf` names: the `canvas/` of the bound account's live session's
//              kept folder in the Grover home; nothing outside it.
//              A symlink is neither listed nor followed; a read refuses any path with a symlink
//              in it, opens without following one, and checks the opened file is the one inside
//              the folder, has one name (no hard link) and is still there once open. The folder
//              itself and its parent are never links. The one canvas rule (`canvasEntries` and
//              `canvasReadable`): no dot name (`.git`, `.env`, `.claude`), no
//              `node_modules` in any case, nothing the folder's `.gitignore` files exclude (read
//              here, never through a link; one that can't be read whole hides its folder). A read
//              that serves the canvas app (`serve`) skips the `.gitignore` check only: what the app
//              serves is its own choice; every other check above holds.
//   bounded    FOLDER_LIMITS: entries, depth, path length, bytes read.
//   timed      each call answers within `deadlineMs`, `timeout` past it.
//   read-only  only read calls on the file system (`read-only.rules.spec.ts` checks the source).
//
// Nothing here logs a path or a byte of the folder.

export type FolderCallResult = ReturnType<typeof folderResult>

export interface FolderReader {
  /** One `folder_*` call; never throws, always answers within the deadline. */
  call(name: string, args: Readonly<Record<string, unknown>>): Promise<FolderCallResult>
}

export interface FolderReaderDeps {
  /** The session's working folder (absolute) while it runs here for the bound account, else null. */
  readonly rootOf: (session: string) => string | null
  readonly deadlineMs?: number
  readonly log?: Log
}

class Refused extends Error {
  constructor(readonly code: FolderFailureCode) {
    super(code)
  }
}

const MAX_STRAGGLERS = 2

const fail = (code: FolderFailureCode): FolderCallResult => folderResult({ code }, true)
const hidden = (name: string): boolean =>
  name.startsWith('.') || CANVAS_HIDDEN_NAMES.includes(name.toLowerCase())
const inside = (root: string, full: string): boolean => full.startsWith(root + sep)

/**
 * The session's folder, resolved; refused `no_folder` when there is none or it isn't a folder. The
 * folder and its parent (the PTY's own folder) are real folders, never symlinks: an agent that swaps
 * its working folder for a link to somewhere else gets `no_folder`, not that somewhere.
 */
async function rootFor(deps: FolderReaderDeps, session: string): Promise<string> {
  const root = deps.rootOf(session)
  if (!root) throw new Refused('no_folder')
  try {
    const parent = dirname(root)
    for (const at of [parent, root]) {
      const st = await lstat(at)
      if (st.isSymbolicLink() || !st.isDirectory()) throw new Refused('no_folder')
    }
    const real = await realpath(root)
    const expected = join(await realpath(dirname(parent)), basename(parent), basename(root))
    if (real !== expected) throw new Refused('no_folder')
    return real
  } catch (e) {
    throw e instanceof Refused ? e : new Refused('no_folder')
  }
}

/** Same file system object: a folder or file not swapped between two looks. */
const same = (a: { ino: number; dev: number }, b: { ino: number; dev: number }): boolean =>
  a.ino === b.ino && a.dev === b.dev

/**
 * the `.gitignore` of the folder `rel`; undefined when it has none. `text` is null (its
 * folder hidden) when it isn't a plain file (a link is never followed) or can't be read whole.
 */
async function gitignoreOf(root: string, rel: string): Promise<GitignoreFile | undefined> {
  const at = join(root, rel, '.gitignore')
  const st = await lstat(at).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : e))
  if (st === null) return undefined
  if (st instanceof Error || !st.isFile() || st.size > CANVAS_GITIGNORE_MAX_BYTES)
    return { dir: rel, text: null }
  if (typeof constants.O_NOFOLLOW !== 'number') return { dir: rel, text: null }
  const fh = await open(at, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(
    () => null,
  )
  if (!fh) return { dir: rel, text: null }
  try {
    const buf = Buffer.alloc(CANVAS_GITIGNORE_MAX_BYTES + 1)
    let got = 0
    for (;;) {
      const { bytesRead } = await fh.read(buf, got, buf.length - got, got)
      if (bytesRead === 0) break
      got += bytesRead
      if (got > CANVAS_GITIGNORE_MAX_BYTES) return { dir: rel, text: null }
    }
    // As the box reads one: text that isn't UTF-8 can't be read whole, so its folder is hidden.
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, got))
    return { dir: rel, text }
  } catch {
    return { dir: rel, text: null }
  } finally {
    await fh.close().catch(() => undefined)
  }
}

/** The most `.gitignore` files a listing reads, as the box's reader (past it, nothing is listed). */
export const FOLDER_GITIGNORES_MAX = 200

/** The `.gitignore` files of `rel` and the folders above it: all a path below `rel` answers to. */
const above = (all: ReadonlyMap<string, GitignoreFile>, rel: string): GitignoreFile[] => {
  const dirs = ['']
  if (rel !== '')
    rel.split('/').forEach((_, i, parts) => dirs.push(parts.slice(0, i + 1).join('/')))
  return dirs.flatMap((d) => {
    const g = all.get(d)
    return g ? [g] : []
  })
}

/** the folder's entries, breadth first, names in order within each folder. */
async function list(root: string, late: () => boolean): Promise<FolderAnswer<'folder_list'>> {
  const entries: FolderEntry[] = []
  // each walked folder's `.gitignore`, read before its names (a parent's before its
  // children's): an excluded folder is never walked into.
  const gitignores = new Map<string, GitignoreFile>()
  const queue: { rel: string; depth: number }[] = [{ rel: '', depth: 0 }]
  let truncated = false
  while (queue.length > 0 && !truncated) {
    if (late()) throw new Refused('timeout')
    const { rel, depth } = queue.shift() as { rel: string; depth: number }
    const dir = rel === '' ? root : join(root, rel)
    // A folder swapped for a link since it was listed is not walked into, and one swapped while it
    // was read (the same object before and after, still a real folder inside) gives no names.
    const before = await lstat(dir).catch(() => null)
    if (!before?.isDirectory()) continue
    if (rel !== '' && !inside(root, await realpath(dir).catch(() => ''))) continue
    const own = await gitignoreOf(root, rel)
    if (own) gitignores.set(rel, own)
    // Fails closed as the box does: past the bound, nothing is listed.
    if (gitignores.size > FOLDER_GITIGNORES_MAX) return { entries: [], truncated: true }
    // Only this folder's and its parents' files apply to its names: each listing compiles at most
    // FOLDER_LIMITS.depth of them, never every file read so far.
    const rules = gitignoreRules(above(gitignores, rel))
    const names: { name: string; kind: FolderEntry['kind'] }[] = []
    const handle = await opendir(dir).catch(() => null)
    if (!handle) continue
    try {
      for await (const d of handle) {
        // A link, a device or a socket is never listed (files and folders only).
        if (hidden(d.name) || d.isSymbolicLink() || !(d.isDirectory() || d.isFile())) continue
        // A name no path may spell (too long, a backslash, a control character) or one excluded is
        // dropped before it is counted: it never crowds out a visible one.
        const path = rel === '' ? d.name : `${rel}/${d.name}`
        if (folderPath(path) !== path || ignored(rules, path, d.isDirectory())) continue
        if (late()) throw new Refused('timeout')
        names.push({
          name: d.name,
          kind: d.isDirectory() ? 'dir' : 'file',
        })
        // One folder can't hold the walk past its bound (one more says `truncated`).
        if (names.length > FOLDER_LIMITS.entries) break
      }
    } finally {
      await handle.close().catch(() => undefined)
    }
    const after = await lstat(dir).catch(() => null)
    if (!after?.isDirectory() || !same(before, after)) continue
    names.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const n of names) {
      const path = rel === '' ? n.name : `${rel}/${n.name}`
      if (entries.length >= FOLDER_LIMITS.entries) {
        truncated = true
        break
      }
      let size: number | null = null
      if (n.kind === 'file') {
        if (late()) throw new Refused('timeout')
        const st = await lstat(join(root, path)).catch(() => null)
        if (!st?.isFile()) continue // gone, or swapped, since it was listed
        size = st.size
      }
      entries.push({ path, kind: n.kind, size })
      if (n.kind === 'dir' && depth + 1 < FOLDER_LIMITS.depth)
        queue.push({ rel: path, depth: depth + 1 })
    }
  }
  return { entries: canvasEntries(entries, [...gitignores.values()]), truncated }
}

/**
 * one file's bytes, at most `maxBytes`; never through a symlink. `serve`:
 * the read that serves the canvas app, which `.gitignore` files do not limit.
 */
async function read(
  root: string,
  raw: string,
  maxBytes: number,
  serve: boolean,
  late: () => boolean,
): Promise<FolderAnswer<'folder_read'>> {
  const path = folderPath(raw)
  if (path === null) throw new Refused('invalid')
  // Without a no-follow open (Windows) the read can't promise it, so it doesn't read.
  if (typeof constants.O_NOFOLLOW !== 'number') throw new Refused('failed')
  // Every part is a real folder, and the last a real file: no symlink anywhere on the way.
  const parts = path.split('/')
  let at = root
  for (let i = 0; i < parts.length; i++) {
    at = join(at, parts[i] as string)
    const st = await lstat(at).catch(() => null)
    const last = i === parts.length - 1
    if (!st || (last ? !st.isFile() : !st.isDirectory())) throw new Refused('not_found')
  }
  // what `canvasEntries` would drop is never read; the `.gitignore` of the folder and of
  // each folder on the way (each just checked to be a real folder). Serving skips only this.
  if (!serve) {
    const gitignores: GitignoreFile[] = []
    for (let i = 0; i < parts.length; i++) {
      const g = await gitignoreOf(root, parts.slice(0, i).join('/'))
      if (g) gitignores.push(g)
    }
    if (!canvasReadable(path, gitignores)) throw new Refused('not_found')
  }
  const full = at
  if (!inside(root, full) || (await realpath(full).catch(() => '')) !== full)
    throw new Refused('not_found')
  const before = await lstat(full)
  // O_NOFOLLOW: a link swapped in since the check is refused; O_NONBLOCK: a pipe never hangs it.
  const fh = await open(
    full,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => null)
  if (!fh) throw new Refused('not_found')
  try {
    const st = await fh.stat()
    // A hard link (more than one name) may be a file outside the folder: not read.
    if (!st.isFile() || !same(st, before) || st.nlink > 1) throw new Refused('not_found')
    // Looked at again once open: a parent folder swapped for a link meanwhile is refused.
    const again = await lstat(full).catch(() => null)
    if (!again || !same(again, st) || (await realpath(full).catch(() => '')) !== full)
      throw new Refused('not_found')
    if (st.size > maxBytes) throw new Refused('too_big')
    // One byte more than its size tells a file that grew while read: `too_big` past maxBytes,
    // else `busy` (it is being written; ask again). The buffer is never more than maxBytes + 1.
    const buf = Buffer.alloc(st.size + 1)
    let got = 0
    for (;;) {
      if (late()) throw new Refused('timeout')
      const { bytesRead } = await fh.read(buf, got, buf.length - got, got)
      if (bytesRead === 0) break
      got += bytesRead
      if (got > st.size) throw new Refused(got > maxBytes ? 'too_big' : 'busy')
    }
    return { size: got, data: buf.subarray(0, got).toString('base64') }
  } finally {
    await fh.close().catch(() => undefined)
  }
}

export function createFolderReader(deps: FolderReaderDeps): FolderReader {
  const deadlineMs = deps.deadlineMs ?? FOLDER_LIMITS.deadlineMs

  async function run(name: string, args: Readonly<Record<string, unknown>>, late: () => boolean) {
    if (!isFolderMethod(name)) throw new Refused('invalid')
    if (name === 'folder_list') {
      const a = FOLDER_INPUTS.folder_list.safeParse(args)
      if (!a.success) throw new Refused('invalid')
      return folderResult(await list(await rootFor(deps, a.data.session), late))
    }
    const a = FOLDER_INPUTS.folder_read.safeParse(args)
    if (!a.success) throw new Refused('invalid')
    const root = await rootFor(deps, a.data.session)
    const serve = a.data.serve === true
    return folderResult(await read(root, a.data.path, a.data.maxBytes, serve, late))
  }

  // Calls answered `timeout` whose file system work still runs (a hung mount): past the cap, new
  // calls answer `busy` so they can't tie up every file system thread of the app.
  let stragglers = 0

  return {
    async call(name, args) {
      if (stragglers >= MAX_STRAGGLERS) return fail('busy')
      const started = Date.now()
      let timer: NodeJS.Timeout | undefined
      let settled = false
      const late = new Promise<FolderCallResult>((done) => {
        timer = setTimeout(() => done(fail('timeout')), deadlineMs)
      })
      const work = run(name, args, () => Date.now() - started >= deadlineMs)
        .catch((e: unknown): FolderCallResult => {
          if (e instanceof Refused) return fail(e.code)
          deps.log?.('folder_call_failed', { method: name.slice(0, 40) })
          return fail('failed')
        })
        .finally(() => {
          settled = true
        })
      try {
        return await Promise.race([work, late])
      } finally {
        clearTimeout(timer)
        if (!settled) {
          stragglers++
          void work.finally(() => stragglers--)
        }
      }
    },
  }
}
