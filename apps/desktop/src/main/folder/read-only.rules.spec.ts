import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// `folder.read` is read-only by its source. The reader
// opens files read-only and calls no file-system function that writes, moves, links or deletes.

const SOURCE = readFileSync(join(__dirname, 'folder-reader.ts'), 'utf8')
  // Comments may name what the code never does.
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/.*$/gm, '')

describe('read-only', () => {
  it.each([
    'writeFile',
    'appendFile',
    'mkdir',
    'rmdir',
    'rm(',
    'rmSync',
    'unlink',
    'rename',
    'copyFile',
    'cp(',
    'symlink',
    'link(',
    'chmod',
    'chown',
    'truncate(', // the call; the answer's `truncated` field is not one
    'utimes',
    'createWriteStream',
    '.write(',
    'O_WRONLY',
    'O_RDWR',
    'O_CREAT',
    'O_APPEND',
    'O_TRUNC',
  ])('the folder reader never calls %s', (name) => {
    expect(SOURCE.includes(name)).toBe(false)
  })

  it('every open is read-only and refuses a symlink', () => {
    const opens = [...SOURCE.matchAll(/\bopen\(([^)]*)\)/g)].map((m) => m[1] ?? '')
    expect(opens.length).toBeGreaterThan(0)
    for (const o of opens) expect(o).toMatch(/O_RDONLY.*O_NOFOLLOW/)
  })

  it('it imports only read functions of node:fs', () => {
    const fs = [...SOURCE.matchAll(/import \{([^}]*)\} from 'node:fs(?:\/promises)?'/g)]
      .flatMap((m) => (m[1] ?? '').split(','))
      .map((s) => s.trim())
      .filter(Boolean)
      .sort()
    expect(fs).toEqual(['constants', 'lstat', 'open', 'opendir', 'realpath'])
  })
})
