import { randomUUID } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import { lstat, open, opendir, readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  PICK_CHUNK_BYTES,
  PICK_FILES_MAX,
  PICK_ITEMS_MAX,
  pickedSchema,
  type Picked,
  type PickedItem,
  type PickRead,
} from '../../contracts/pick'
import type { IpcAnswer } from '../../contracts/ipc'

// what `pick@1` answers. The person's choice in the system's
// dialog is the permission, and it covers exactly what they chose: the files, and the files listed
// in the folders. The page names a pick's id and a path that was listed, never a place on the
// computer. A link inside a folder is neither listed nor followed, and a file is read only while it
// is still the one that was picked. Nothing here logs a name or a path. No Electron: the dialog is
// handed in (`pick-electron.ts`).

/** One dialog, files and folders at once (macOS only: elsewhere a dialog takes one or the other). */
export const PICK_DIALOG = {
  properties: ['openFile', 'openDirectory', 'multiSelections'],
} as const

/** how deep a folder is listed. */
const MAX_DEPTH = 16
/** The most folders walked, so a tree of empty ones ends. */
const MAX_FOLDERS = 5000
/** Picks a page may hold at once; each is let go once its files are read. */
const MAX_PICKS = 8

export interface PickBridge {
  choose(): Promise<IpcAnswer<Picked | null>>
  read(o: PickRead): Promise<IpcAnswer<Uint8Array>>
  done(id: string): null
  /** The page went: nothing it picked is read again. */
  dropPage(): void
}

/** A shell with no such dialog (not a Mac): every call answers `unsupported`. */
export function unsupportedPickBridge(): PickBridge {
  const no = () => Promise.resolve({ code: 'unsupported' as const })
  return { choose: no, read: no, done: () => null, dropPage: () => undefined }
}

/** A file as it was when it was picked. */
interface Held {
  readonly full: string
  readonly was: Stats
}
/** What an item may give: its files by path; a picked file's own is under ''. */
type HeldItem = ReadonlyMap<string, Held>

const NOT_FOUND = { code: 'not_found' as const }
const isHidden = (name: string): boolean =>
  name.startsWith('.') || name.toLowerCase() === 'node_modules'
const unchanged = (a: Stats, b: Stats): boolean =>
  a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeMs === b.mtimeMs

/**
 * a folder's files, as the web lists a dropped one: hidden ones named, never opened. Throws when
 * it, or a folder in it, can't be opened: a dropped one is refused then too, never listed as complete.
 */
async function listFolder(
  root: string,
): Promise<{ readonly files: { path: string; size: number }[]; more: boolean; held: HeldItem }> {
  const files: { path: string; size: number }[] = []
  const held = new Map<string, Held>()
  const queue: { rel: string; depth: number }[] = [{ rel: '', depth: 1 }]
  let more = false
  let enough = false
  for (let walked = 0; queue.length > 0 && !enough; walked++) {
    const { rel, depth } = queue.shift() as { rel: string; depth: number }
    if (walked >= MAX_FOLDERS) {
      more = true
      break
    }
    for await (const d of await opendir(join(root, rel))) {
      const path = rel === '' ? d.name : `${rel}/${d.name}`
      const hidden = isHidden(d.name)
      if (!hidden && d.isDirectory()) {
        if (depth < MAX_DEPTH) queue.push({ rel: path, depth: depth + 1 })
        else more = true
        continue
      }
      // A link, a device or a socket is not one of the folder's files.
      if (!hidden && !d.isFile()) continue
      if (files.length >= PICK_FILES_MAX) {
        more = enough = true
        break
      }
      if (hidden) {
        files.push({ path, size: 0 })
        continue
      }
      const full = join(root, path)
      const was = await lstat(full).catch(() => null)
      if (!was?.isFile()) continue
      files.push({ path, size: was.size })
      held.set(path, { full, was })
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : 1))
  return { files, more, held }
}

/** What a chosen thing is called: a disk's root has no name in its path, so it is the disk's own. */
export async function nameOf(chosen: string, volumes = '/Volumes'): Promise<string> {
  const name = basename(chosen)
  if (name) return name
  for (const disk of await readdir(volumes).catch(() => []))
    if ((await realpath(join(volumes, disk)).catch(() => '')) === chosen) return disk
  return 'Disk'
}

/** One thing the person chose; one that can't be read says so. */
async function take(chosen: string): Promise<{ item: PickedItem; held: HeldItem }> {
  const name = await nameOf(chosen)
  let kind: 'file' | 'folder' = 'file'
  try {
    // A link chosen by hand is what it points at: the person chose it in the dialog.
    const full = await realpath(chosen)
    const was = await lstat(full)
    if (was.isFile())
      return { item: { kind: 'file', name, size: was.size }, held: new Map([['', { full, was }]]) }
    if (!was.isDirectory()) throw new Error('neither a file nor a folder')
    kind = 'folder'
    const { files, more, held } = await listFolder(full)
    return { item: { kind: 'folder', name, files, more }, held }
  } catch {
    return { item: { kind: 'unread', name, was: kind }, held: new Map() }
  }
}

/** A picked file's bytes from `offset`, while it is still the file that was picked. */
async function readHeld({ full, was }: Held, offset: number): Promise<Uint8Array | null> {
  // Every folder on the way is still a real one: a link put there since resolves elsewhere.
  if ((await realpath(full).catch(() => '')) !== full) return null
  // O_NOFOLLOW: the file itself isn't a link now; O_NONBLOCK: a pipe never hangs this.
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  const fh = await open(full, flags).catch(() => null)
  if (!fh) return null
  try {
    if (!unchanged(await fh.stat(), was)) return null
    const buf = new Uint8Array(Math.max(0, Math.min(PICK_CHUNK_BYTES, was.size - offset)))
    let got = 0
    while (got < buf.length) {
      const { bytesRead } = await fh.read(buf, got, buf.length - got, offset + got)
      if (bytesRead === 0) return null
      got += bytesRead
    }
    return buf
  } finally {
    await fh.close().catch(() => undefined)
  }
}

export interface PickerDeps {
  /** The system's dialog: the paths the person chose, none when they closed it. */
  readonly dialog: () => Promise<readonly string[]>
}

export function createPicker(deps: PickerDeps): PickBridge {
  const picks = new Map<string, readonly HeldItem[]>()
  let opened = false
  let page = 0
  return {
    async choose() {
      if (opened || picks.size >= MAX_PICKS) return { code: 'busy' }
      opened = true
      const asked = page
      try {
        const chosen = await deps.dialog()
        const got = await Promise.all(chosen.slice(0, PICK_ITEMS_MAX).map((c) => take(c)))
        // The page that asked went meanwhile: the next one gets nothing it didn't ask for.
        if (!got.length || asked !== page) return null
        const picked = { id: `pick-${randomUUID()}`, items: got.map((g) => g.item) }
        // The bridge would refuse it, and the page couldn't let go of a pick it was never told of.
        if (!pickedSchema.safeParse(picked).success) return { code: 'invalid' }
        picks.set(
          picked.id,
          got.map((g) => g.held),
        )
        return picked
      } finally {
        opened = false
      }
    },
    async read({ id, item, path, offset }) {
      const held = picks.get(id)?.[item]?.get(path ?? '')
      return (held && (await readHeld(held, offset))) ?? NOT_FOUND
    },
    done(id) {
      picks.delete(id)
      return null
    },
    dropPage() {
      page++
      picks.clear()
    },
  }
}
