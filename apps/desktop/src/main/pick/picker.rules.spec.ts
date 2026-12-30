import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PICK_CHUNK_BYTES, PICK_FILES_MAX, PICK_ITEMS_MAX, type Picked } from '../../contracts/pick'
import { createPicker, nameOf, PICK_DIALOG } from './picker'

// what the Mac app hands the page after its one dialog, on a
// real folder. Made-up files only.
let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pick-'))
  mkdirSync(join(dir, 'Receipts', 'March'), { recursive: true })
  writeFileSync(join(dir, 'Receipts', 'March', 'gas.csv'), 'gas')
  writeFileSync(join(dir, 'Receipts', 'totals.csv'), 'total')
  writeFileSync(join(dir, 'menu.txt'), 'soup')
  writeFileSync(join(dir, 'private.txt'), 'not picked')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const at = (...p: string[]) => join(dir, ...p)
const picker = (...paths: string[]) => createPicker({ dialog: () => Promise.resolve(paths) })
const chosen = async (p: ReturnType<typeof createPicker>): Promise<Picked> => {
  const got = await p.choose()
  if (!got || 'code' in got) throw new Error('nothing picked')
  return got
}
const text = (v: unknown) => (v instanceof Uint8Array ? Buffer.from(v).toString() : v)

describe('one dialog for files and folders', () => {
  it('the dialog takes files and folders, many at once', () => {
    expect([...PICK_DIALOG.properties].sort()).toEqual([
      'multiSelections',
      'openDirectory',
      'openFile',
    ])
  })

  it('a file and a folder picked together come back by name, with no path on the computer', async () => {
    const got = await chosen(picker(at('menu.txt'), at('Receipts')))
    expect(got.items).toEqual([
      { kind: 'file', name: 'menu.txt', size: 4 },
      {
        kind: 'folder',
        name: 'Receipts',
        files: [
          { path: 'March/gas.csv', size: 3 },
          { path: 'totals.csv', size: 5 },
        ],
        more: false,
      },
    ])
    expect(JSON.stringify(got)).not.toContain(dir)
  })

  it('closing the dialog picks nothing; a second one waits for the first', async () => {
    expect(await picker().choose()).toBeNull()
    let close: (paths: string[]) => void = () => undefined
    const p = createPicker({ dialog: () => new Promise((ok) => (close = ok)) })
    const first = p.choose()
    expect(await p.choose()).toEqual({ code: 'busy' })
    close([])
    expect(await first).toBeNull()
  })

  it('more than a page can take is cut, never held', async () => {
    const many = Array.from({ length: PICK_ITEMS_MAX + 5 }, () => at('menu.txt'))
    expect((await chosen(picker(...many))).items).toHaveLength(PICK_ITEMS_MAX)
  })
})

// The super-user opens anything, so these say nothing there.
const asPerson = process.getuid?.() === 0 ? it.skip : it
describe('what can’t be read is said, never left out', () => {
  afterEach(() => {
    for (const p of [at('Receipts'), at('Receipts', 'March')]) chmodSync(p, 0o755)
  })
  const unread = (name: string, was: 'file' | 'folder') => ({ kind: 'unread', name, was })

  asPerson('a picked folder that can’t be opened', async () => {
    chmodSync(at('Receipts'), 0o000)
    const got = await chosen(picker(at('Receipts'), at('menu.txt')))
    expect(got.items).toEqual([
      unread('Receipts', 'folder'),
      { kind: 'file', name: 'menu.txt', size: 4 },
    ])
  })

  asPerson('a folder inside it that can’t be opened, as a dropped one says', async () => {
    chmodSync(at('Receipts', 'March'), 0o000)
    expect((await chosen(picker(at('Receipts')))).items).toEqual([unread('Receipts', 'folder')])
  })

  it('something gone when the dialog closes is not taken for Cancel', async () => {
    const p = picker(at('gone.txt'))
    const got = await chosen(p)
    expect(got.items).toEqual([unread('gone.txt', 'file')])
    expect(await p.read({ id: got.id, item: 0, offset: 0 })).toEqual({ code: 'not_found' })
  })

  it('a disk’s root goes by the disk’s name', async () => {
    mkdirSync(at('Volumes', 'Backup'), { recursive: true })
    expect(await nameOf('/', at('Volumes'))).toBe('Disk')
    symlinkSync('/', at('Volumes', 'Macintosh HD'))
    expect(await nameOf('/', at('Volumes'))).toBe('Macintosh HD')
    expect(await nameOf('/Users/mo/menu.txt', at('Volumes'))).toBe('menu.txt')
  })

  it('a pick the page can’t be told of is not held', async () => {
    const long = 'x'.repeat(1100)
    const p = picker(`/nowhere/${long}`)
    for (let i = 0; i < 10; i++) expect(await p.choose()).toEqual({ code: 'invalid' })
  })
})

describe('the page reads what was picked and nothing else', () => {
  it('a file’s bytes and a folder’s file’s bytes', async () => {
    const p = picker(at('menu.txt'), at('Receipts'))
    const { id } = await chosen(p)
    expect(text(await p.read({ id, item: 0, offset: 0 }))).toBe('soup')
    expect(text(await p.read({ id, item: 0, offset: 2 }))).toBe('up')
    expect(text(await p.read({ id, item: 1, path: 'March/gas.csv', offset: 0 }))).toBe('gas')
  })

  it('a big file comes a piece at a time', async () => {
    writeFileSync(at('big.bin'), Buffer.alloc(PICK_CHUNK_BYTES + 7, 1))
    const p = picker(at('big.bin'))
    const { id } = await chosen(p)
    const first = await p.read({ id, item: 0, offset: 0 })
    const rest = await p.read({ id, item: 0, offset: PICK_CHUNK_BYTES })
    expect([first, rest].map((b) => (b as Uint8Array).byteLength)).toEqual([PICK_CHUNK_BYTES, 7])
  })

  it.each([
    ['outside it', '../private.txt'],
    ['by its place on the computer', '/etc/hosts'],
    ['never listed', 'March/other.csv'],
    ['a folder', 'March'],
  ])('a path %s is not found', async (_why, path) => {
    const p = picker(at('Receipts'))
    const { id } = await chosen(p)
    expect(await p.read({ id, item: 0, path, offset: 0 })).toEqual({ code: 'not_found' })
  })

  it('another pick’s id, or an item it doesn’t have, is not found', async () => {
    const p = picker(at('menu.txt'))
    const { id } = await chosen(p)
    expect(await p.read({ id: 'pick-other', item: 0, offset: 0 })).toEqual({ code: 'not_found' })
    expect(await p.read({ id, item: 1, offset: 0 })).toEqual({ code: 'not_found' })
    expect(await p.read({ id, item: 0, path: 'menu.txt', offset: 0 })).toEqual({
      code: 'not_found',
    })
  })

  it('a link inside a folder is neither listed nor followed', async () => {
    symlinkSync(at('private.txt'), at('Receipts', 'link.txt'))
    symlinkSync(dir, at('Receipts', 'up'))
    const p = picker(at('Receipts'))
    const got = await chosen(p)
    expect(JSON.stringify(got)).not.toMatch(/link|"up|private/)
    expect(await p.read({ id: got.id, item: 0, path: 'link.txt', offset: 0 })).toEqual({
      code: 'not_found',
    })
  })

  it('a file or a folder swapped for a link after the pick is not read', async () => {
    const p = picker(at('Receipts'))
    const { id } = await chosen(p)
    rmSync(at('Receipts', 'totals.csv'))
    symlinkSync(at('private.txt'), at('Receipts', 'totals.csv'))
    expect(await p.read({ id, item: 0, path: 'totals.csv', offset: 0 })).toEqual({
      code: 'not_found',
    })
    renameSync(at('Receipts', 'March'), at('moved'))
    symlinkSync(at('moved'), at('Receipts', 'March'))
    expect(await p.read({ id, item: 0, path: 'March/gas.csv', offset: 0 })).toEqual({
      code: 'not_found',
    })
  })

  it('a file put in the place of the picked one is not read', async () => {
    const p = picker(at('menu.txt'))
    const { id } = await chosen(p)
    linkSync(at('private.txt'), at('new'))
    renameSync(at('new'), at('menu.txt'))
    expect(await p.read({ id, item: 0, offset: 0 })).toEqual({ code: 'not_found' })
  })

  it('a hidden file or folder is counted, never opened', async () => {
    writeFileSync(at('Receipts', '.env'), 'KEY=1')
    mkdirSync(at('Receipts', 'node_modules', 'a'), { recursive: true })
    writeFileSync(at('Receipts', 'node_modules', 'a', 'b.js'), 'x')
    const p = picker(at('Receipts'))
    const got = await chosen(p)
    const [folder] = got.items
    expect(folder?.kind === 'folder' && folder.files.map((f) => [f.path, f.size])).toEqual([
      ['.env', 0],
      ['March/gas.csv', 3],
      ['node_modules', 0],
      ['totals.csv', 5],
    ])
    expect(await p.read({ id: got.id, item: 0, path: '.env', offset: 0 })).toEqual({
      code: 'not_found',
    })
  })

  it('a folder with more files than a listing holds says so', async () => {
    for (let i = 0; i <= PICK_FILES_MAX; i++) writeFileSync(at('Receipts', `n${i}.txt`), '')
    const [folder] = (await chosen(picker(at('Receipts')))).items
    expect(folder).toMatchObject({ kind: 'folder', more: true })
    expect(folder?.kind === 'folder' && folder.files.length).toBe(PICK_FILES_MAX)
  })

  it('past 16 levels only that branch stops, and the folder says there is more', async () => {
    const down = (n: number) => Array.from({ length: n }, (_, i) => `d${i + 1}`)
    mkdirSync(at('Receipts', 'a', ...down(17)), { recursive: true })
    mkdirSync(at('Receipts', 'b', ...down(14)), { recursive: true })
    writeFileSync(at('Receipts', 'b', ...down(14), 'last.txt'), 'x')
    const [folder] = (await chosen(picker(at('Receipts')))).items
    expect(folder).toMatchObject({ kind: 'folder', more: true })
    expect(folder?.kind === 'folder' && folder.files.map((f) => f.path)).toContain(
      `b/${down(14).join('/')}/last.txt`,
    )
  })

  it('once let go, or once the page went, nothing is read', async () => {
    const p = picker(at('menu.txt'))
    const a = await chosen(p)
    const b = await chosen(p)
    p.done(a.id)
    expect(await p.read({ id: a.id, item: 0, offset: 0 })).toEqual({ code: 'not_found' })
    expect(text(await p.read({ id: b.id, item: 0, offset: 0 }))).toBe('soup')
    p.dropPage()
    expect(await p.read({ id: b.id, item: 0, offset: 0 })).toEqual({ code: 'not_found' })
  })

  it('a page that went while the dialog was open gets nothing', async () => {
    let close: (paths: string[]) => void = () => undefined
    const p = createPicker({ dialog: () => new Promise((ok) => (close = ok)) })
    const got = p.choose()
    p.dropPage()
    close([at('menu.txt')])
    expect(await got).toBeNull()
  })
})
