import {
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
import { FOLDER_LIMITS, readFolderAnswer } from '@grover/device-protocol'
import { createFolderReader, type FolderReader } from './folder-reader'

// `folder.read` on the desktop, against a real
// temporary folder: only the session's own working folder, no symlink followed, no dot name or
// node_modules, bounded, timed. Made-up content.

const SESSION = 'as_3f2b1c0d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
let base: string
let work: string
let outside: string
let reader: FolderReader

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'folder-reader-'))
  work = join(base, 'pty-1', 'workspace')
  outside = join(base, 'outside')
  mkdirSync(join(work, 'assets'), { recursive: true })
  mkdirSync(outside)
  writeFileSync(join(work, 'index.html'), '<h1>Sunday rota: rooms 1 to 3</h1>')
  writeFileSync(join(work, 'assets', 'style.css'), 'h1 { color: teal }')
  writeFileSync(join(outside, 'secret.txt'), 'private notes')
  reader = createFolderReader({ rootOf: (s) => (s === SESSION ? work : null) })
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const list = async (session = SESSION) =>
  readFolderAnswer('folder_list', (await reader.call('folder_list', { session })) as never)
const read = async (path: string, maxBytes = 1024, session = SESSION) =>
  readFolderAnswer(
    'folder_read',
    (await reader.call('folder_read', { session, path, maxBytes })) as never,
  )
/** a read in serve mode (the canvas app's own files): `.gitignore` is the app's choice. */
const serve = async (path: string, maxBytes = 1024) =>
  readFolderAnswer(
    'folder_read',
    (await reader.call('folder_read', { session: SESSION, path, maxBytes, serve: true })) as never,
  )
const text = (r: Awaited<ReturnType<typeof read>>): string =>
  r.ok ? Buffer.from(r.value.data, 'base64').toString('utf8') : `(${r.code})`

describe('list and read a live session’s working folder', () => {
  it('the listing is the folder’s entries, breadth first, names in order, sizes for files', async () => {
    expect(await list()).toEqual({
      ok: true,
      value: {
        entries: [
          { path: 'assets', kind: 'dir', size: null },
          { path: 'index.html', kind: 'file', size: 34 },
          { path: 'assets/style.css', kind: 'file', size: 18 },
        ],
        truncated: false,
      },
    })
  })

  it('a read answers the file’s bytes', async () => {
    expect(text(await read('index.html'))).toBe('<h1>Sunday rota: rooms 1 to 3</h1>')
    expect(text(await read('assets/style.css'))).toBe('h1 { color: teal }')
  })

  it('a session with no live folder here is no_folder (ended, another account’s, unknown)', async () => {
    expect(await list('as_other')).toEqual({ ok: false, code: 'no_folder' })
    expect(await read('index.html', 1024, 'as_other')).toEqual({ ok: false, code: 'no_folder' })
    rmSync(work, { recursive: true })
    expect(await list()).toEqual({ ok: false, code: 'no_folder' })
  })

  it('a method it doesn’t know, or bad arguments, is invalid', async () => {
    for (const [name, args] of [
      ['folder_write', { session: SESSION }],
      ['folder_list', { session: '../x' }],
      ['folder_read', { session: SESSION, path: 'index.html' }],
    ] as const)
      expect(readFolderAnswer('folder_list', (await reader.call(name, args)) as never)).toEqual({
        ok: false,
        code: 'invalid',
      })
  })
})

describe('confined to the folder', () => {
  it('a symlink is neither listed nor followed, to a file or a folder outside', async () => {
    symlinkSync(join(outside, 'secret.txt'), join(work, 'notes.txt'))
    symlinkSync(outside, join(work, 'more'))
    const r = await list()
    expect(r.ok && r.value.entries.map((e) => e.path)).toEqual([
      'assets',
      'index.html',
      'assets/style.css',
    ])
    expect(JSON.stringify(r)).not.toContain('secret')
    expect(await read('notes.txt')).toEqual({ ok: false, code: 'not_found' })
    expect(await read('more/secret.txt')).toEqual({ ok: false, code: 'not_found' })
  })

  it('a folder inside that is a link to a folder outside is not walked or read through', async () => {
    symlinkSync(outside, join(work, 'assets', 'linked'))
    const r = await list()
    expect(r.ok && r.value.entries.map((e) => e.path)).not.toContain('assets/linked/secret.txt')
    expect(await read('assets/linked/secret.txt')).toEqual({ ok: false, code: 'not_found' })
  })

  it('a path that leaves the folder is invalid, never read', async () => {
    for (const p of ['../outside/secret.txt', '/etc/hosts', 'assets/../../outside/secret.txt'])
      expect(await read(p)).toEqual({ ok: false, code: 'invalid' })
  })

  it('dot names and node_modules are neither listed nor read', async () => {
    writeFileSync(join(work, '.env'), 'TOKEN=x')
    mkdirSync(join(work, '.git'))
    writeFileSync(join(work, '.git', 'config'), '[core]')
    mkdirSync(join(work, 'node_modules', 'left-pad'), { recursive: true })
    writeFileSync(join(work, 'node_modules', 'left-pad', 'index.js'), 'x')
    const r = await list()
    expect(r.ok && r.value.entries.map((e) => e.path)).toEqual([
      'assets',
      'index.html',
      'assets/style.css',
    ])
    for (const p of ['.env', '.git/config', 'node_modules/left-pad/index.js'])
      expect(await read(p)).toEqual({ ok: false, code: 'invalid' })
  })

  it('node_modules in any case is neither listed nor read', async () => {
    mkdirSync(join(work, 'Node_Modules'))
    writeFileSync(join(work, 'Node_Modules', 'x.js'), 'x')
    const r = await list()
    expect(r.ok && r.value.entries.map((e) => e.path)).not.toContain('Node_Modules')
    expect(await read('Node_Modules/x.js')).toEqual({ ok: false, code: 'invalid' })
  })

  it('a working folder swapped for a link to somewhere else is no_folder, never that place', async () => {
    renameSync(work, join(base, 'gone'))
    symlinkSync(outside, work)
    expect(await list()).toEqual({ ok: false, code: 'no_folder' })
    expect(await read('secret.txt')).toEqual({ ok: false, code: 'no_folder' })
  })

  it('the PTY’s own folder swapped for a link is no_folder too', async () => {
    const pty = join(base, 'pty-1')
    renameSync(pty, join(base, 'gone'))
    mkdirSync(join(outside, 'workspace'))
    writeFileSync(join(outside, 'workspace', 'secret.txt'), 'private notes')
    symlinkSync(outside, pty)
    expect(await read('secret.txt')).toEqual({ ok: false, code: 'no_folder' })
  })

  it('a hard link to a file outside is not read', async () => {
    linkSync(join(outside, 'secret.txt'), join(work, 'notes.txt'))
    expect(await read('notes.txt')).toEqual({ ok: false, code: 'not_found' })
  })

  it('a folder or a missing file is not_found', async () => {
    expect(await read('assets')).toEqual({ ok: false, code: 'not_found' })
    expect(await read('nope.html')).toEqual({ ok: false, code: 'not_found' })
  })
})

describe('nothing the folder’s .gitignore files exclude', () => {
  const paths = async (): Promise<string[]> => {
    const r = await list()
    return r.ok ? r.value.entries.map((e) => e.path) : []
  }

  it('what a .gitignore excludes is neither listed nor read; the rest is', async () => {
    writeFileSync(join(work, '.gitignore'), 'drafts/\n*.log\n')
    mkdirSync(join(work, 'drafts'))
    writeFileSync(join(work, 'drafts', 'plan.md'), 'Dana: rooms 4 to 6')
    writeFileSync(join(work, 'build.log'), 'ok')
    expect(await paths()).toEqual(['assets', 'index.html', 'assets/style.css'])
    expect(await read('drafts/plan.md')).toEqual({ ok: false, code: 'not_found' })
    expect(await read('build.log')).toEqual({ ok: false, code: 'not_found' })
    expect(text(await read('index.html'))).toContain('Sunday rota')
  })

  it('a nested .gitignore applies below its folder only', async () => {
    writeFileSync(join(work, 'assets', '.gitignore'), '*.css\n')
    writeFileSync(join(work, 'top.css'), 'p {}')
    expect(await paths()).toEqual(['assets', 'index.html', 'top.css'])
    expect(await read('assets/style.css')).toEqual({ ok: false, code: 'not_found' })
    expect(text(await read('top.css'))).toBe('p {}')
  })

  it('a .gitignore that can’t be read whole hides its whole folder', async () => {
    writeFileSync(join(work, 'assets', '.gitignore'), 'x'.repeat(64 * 1024 + 1))
    expect(await paths()).toEqual(['assets', 'index.html'])
    expect(await read('assets/style.css')).toEqual({ ok: false, code: 'not_found' })
  })

  it('a .gitignore that isn’t UTF-8 hides its folder, as on the box', async () => {
    writeFileSync(join(work, 'assets', '.gitignore'), Buffer.from([0xff, 0xfe, 0x2a, 0x0a]))
    expect(await paths()).toEqual(['assets', 'index.html'])
  })

  it('a rule excludes a name in either case (a Mac’s disk ignores case)', async () => {
    writeFileSync(join(work, '.gitignore'), 'Drafts/\n')
    mkdirSync(join(work, 'drafts'))
    writeFileSync(join(work, 'drafts', 'plan.md'), 'Luis: rooms 7 to 9')
    expect(await paths()).toEqual(['assets', 'index.html', 'assets/style.css'])
    expect(await read('drafts/plan.md')).toEqual({ ok: false, code: 'not_found' })
  })

  it('excluded names never crowd visible ones out of the listing', async () => {
    writeFileSync(join(work, '.gitignore'), '*.log\n')
    for (let i = 0; i < FOLDER_LIMITS.entries + 50; i++) writeFileSync(join(work, `${i}.log`), '')
    const r = await list()
    expect(r.ok && r.value).toEqual({
      entries: [
        { path: 'assets', kind: 'dir', size: null },
        { path: 'index.html', kind: 'file', size: 34 },
        { path: 'assets/style.css', kind: 'file', size: 18 },
      ],
      truncated: false,
    })
  })

  it('a .gitignore that is a link is never followed, and hides its folder', async () => {
    writeFileSync(join(outside, 'rules'), '!*\n')
    symlinkSync(join(outside, 'rules'), join(work, 'assets', '.gitignore'))
    expect(await paths()).toEqual(['assets', 'index.html'])
    expect(await read('assets/style.css')).toEqual({ ok: false, code: 'not_found' })
  })
})

describe('serving the canvas app ignores .gitignore, and nothing else', () => {
  beforeEach(() => {
    writeFileSync(join(work, '.gitignore'), 'dist/\n')
    mkdirSync(join(work, 'dist'))
    writeFileSync(join(work, 'dist', 'app.js'), 'console.log("Priya")')
  })

  it('a gitignored dist/app.js is served, but neither listed nor read for Files', async () => {
    expect(text(await serve('dist/app.js'))).toBe('console.log("Priya")')
    const r = await list()
    expect(r.ok && r.value.entries.map((e) => e.path)).toEqual([
      'assets',
      'index.html',
      'assets/style.css',
    ])
    expect(await read('dist/app.js')).toEqual({ ok: false, code: 'not_found' })
  })

  it('a .gitignore that can’t be read whole hides nothing from serving', async () => {
    writeFileSync(join(work, 'assets', '.gitignore'), 'x'.repeat(64 * 1024 + 1))
    expect(await read('assets/style.css')).toEqual({ ok: false, code: 'not_found' })
    expect(text(await serve('assets/style.css'))).toBe('h1 { color: teal }')
  })

  it('a dot file or node_modules is never served', async () => {
    writeFileSync(join(work, '.env'), 'SECRET=Dana')
    mkdirSync(join(work, 'node_modules'))
    writeFileSync(join(work, 'node_modules', 'x.js'), 'x')
    mkdirSync(join(work, 'dist', '.cache'))
    writeFileSync(join(work, 'dist', '.cache', 'y.js'), 'y')
    for (const path of ['.env', '.gitignore', 'node_modules/x.js', 'dist/.cache/y.js'])
      expect(await serve(path)).toEqual({ ok: false, code: 'invalid' })
  })

  it('a symlink is never served, to a file or through a folder', async () => {
    symlinkSync(join(outside, 'secret.txt'), join(work, 'dist', 'notes.txt'))
    symlinkSync(outside, join(work, 'more'))
    expect(await serve('dist/notes.txt')).toEqual({ ok: false, code: 'not_found' })
    expect(await serve('more/secret.txt')).toEqual({ ok: false, code: 'not_found' })
  })

  it('a hard link is never served', async () => {
    linkSync(join(outside, 'secret.txt'), join(work, 'dist', 'copy.txt'))
    expect(await serve('dist/copy.txt')).toEqual({ ok: false, code: 'not_found' })
  })
})

describe('bounded and timed', () => {
  it('a file over the read’s maxBytes is too_big, and nothing of it is sent', async () => {
    writeFileSync(join(work, 'big.json'), 'x'.repeat(2048))
    expect(await read('big.json', 2047)).toEqual({ ok: false, code: 'too_big' })
    expect(await read('big.json', 2048)).toMatchObject({ ok: true, value: { size: 2048 } })
  })

  it('past FOLDER_LIMITS.entries the listing stops and says truncated', async () => {
    const many = join(work, 'many')
    mkdirSync(many)
    for (let i = 0; i < FOLDER_LIMITS.entries + 5; i++) writeFileSync(join(many, `f${i}.txt`), '')
    const r = await list()
    expect(r.ok && r.value.entries.length).toBe(FOLDER_LIMITS.entries)
    expect(r.ok && r.value.truncated).toBe(true)
  })

  it('folders deeper than FOLDER_LIMITS.depth are not walked', async () => {
    let at = work
    for (let i = 0; i < FOLDER_LIMITS.depth + 2; i++) mkdirSync((at = join(at, `d${i}`)))
    const r = await list()
    const deepest = Math.max(...(r.ok ? r.value.entries.map((e) => e.path.split('/').length) : []))
    expect(deepest).toBe(FOLDER_LIMITS.depth)
  })

  it('a call that can’t finish in its deadline answers timeout', async () => {
    const slow = createFolderReader({
      rootOf: () => {
        // A lookup that blocks the walk past the deadline.
        const until = Date.now() + 60
        while (Date.now() < until);
        return work
      },
      deadlineMs: 20,
    })
    expect(
      readFolderAnswer(
        'folder_list',
        (await slow.call('folder_list', { session: SESSION })) as never,
      ),
    ).toEqual({ ok: false, code: 'timeout' })
  })
})
