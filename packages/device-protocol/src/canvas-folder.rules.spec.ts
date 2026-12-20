import {
  CANVAS_GITIGNORE_MAX_BYTES,
  canvasEntries,
  canvasPath,
  canvasReadable,
  gitignoreRules,
  ignored,
  type CanvasRawEntry,
} from './canvas-folder'

// the one rule for what a channel sees of a session's
// `canvas/` folder, shared by the cloud box's reader and the Mac's folder capability.

const file = (path: string, size = 1): CanvasRawEntry => ({ path, kind: 'file', size })
const dir = (path: string): CanvasRawEntry => ({ path, kind: 'dir', size: null })
const paths = (raw: CanvasRawEntry[], gi: { dir: string; text: string | null }[]) =>
  canvasEntries(raw, gi).map((e) => e.path)

describe('canvasPath', () => {
  it.each([
    ['index.html', 'index.html'],
    ['a/b/c.js', 'a/b/c.js'],
    ['/etc/passwd', null],
    ['../x', null],
    ['a/../b', null],
    ['./a', null],
    ['a//b', null],
    ['a\\b', null],
    ['a\u0000b', null],
    ['.env', null],
    ['a/.git/config', null],
    ['node_modules/x/index.js', null],
    ['Node_Modules/x/index.js', null],
    ['', null],
    ['x'.repeat(301), null],
  ])('%j is %j', (raw, want) => {
    expect(canvasPath(raw)).toBe(want)
  })
})

describe('canvasEntries', () => {
  it('no dotfile, no dot-folder, no node_modules, no link, no device', () => {
    expect(
      paths(
        [
          file('index.html'),
          file('.env'),
          dir('.git'),
          file('.git/config'),
          dir('node_modules'),
          file('node_modules/a.js'),
          { path: 'link.html', kind: 'link', size: null },
          { path: 'fifo', kind: 'other', size: null },
          dir('src'),
          file('src/app.js'),
        ],
        [],
      ),
    ).toEqual(['index.html', 'src', 'src/app.js'])
  })

  it('the root .gitignore hides what it names (files, globs, and a dir-only pattern)', () => {
    const raw = [
      file('index.html'),
      file('secrets.json'),
      file('debug.log'),
      dir('dist'),
      file('dist/bundle.js'),
      file('build'),
    ]
    expect(
      paths(raw, [{ dir: '', text: 'secrets.json\n*.log\n# a comment\ndist/\nbuild/\n' }]),
    ).toEqual(
      // `build/` matches folders only: a file named build stays.
      ['index.html', 'build'],
    )
  })

  it('negation brings a file back, but never one inside an excluded folder', () => {
    const raw = [file('a.log'), file('keep.log'), dir('logs'), file('logs/keep.log')]
    expect(paths(raw, [{ dir: '', text: '*.log\n!keep.log\nlogs/\n' }])).toEqual(['keep.log'])
  })

  it('hidden when git would hide it on either host: matching case (Linux) or not (a Mac)', () => {
    // B.ENV: a Mac hides it. example.env: only a Mac brings it back (Linux keeps it hidden).
    const raw = [file('a.env'), file('B.ENV'), file('Example.env'), file('example.env')]
    expect(paths(raw, [{ dir: '', text: '*.env\n!Example.env\n' }])).toEqual(['Example.env'])
  })

  it('a nested .gitignore applies below its own folder, and can re-include', () => {
    const raw = [
      file('notes.txt'),
      dir('sub'),
      file('sub/notes.txt'),
      file('sub/private.txt'),
      dir('other'),
      file('other/private.txt'),
    ]
    const gi = [
      { dir: '', text: 'notes.txt\n' },
      { dir: 'sub', text: '!notes.txt\nprivate.txt\n' },
    ]
    expect(paths(raw, gi)).toEqual(['sub', 'sub/notes.txt', 'other', 'other/private.txt'])
  })

  it('** matches at any depth, and a leading slash anchors to its folder', () => {
    const raw = [
      dir('a'),
      dir('a/b'),
      file('a/b/x.tmp'),
      file('x.tmp'),
      file('top.txt'),
      dir('d'),
      file('d/top.txt'),
    ]
    expect(paths(raw, [{ dir: '', text: '**/*.tmp\n/top.txt\n' }])).toEqual([
      'a',
      'a/b',
      'd',
      'd/top.txt',
    ])
  })

  it('a .gitignore that could not be read whole hides its whole folder (fails closed)', () => {
    const raw = [
      file('index.html'),
      dir('sub'),
      file('sub/a.txt'),
      dir('sub/deep'),
      file('sub/deep/b.txt'),
    ]
    expect(paths(raw, [{ dir: 'sub', text: null }])).toEqual(['index.html', 'sub'])
    const huge = 'x\n'.repeat(CANVAS_GITIGNORE_MAX_BYTES)
    expect(paths(raw, [{ dir: 'sub', text: huge }])).toEqual(['index.html', 'sub'])
  })

  it('a .gitignore whose folder no listed path could reach is dropped', () => {
    expect(
      gitignoreRules([
        { dir: '../x', text: '*' },
        { dir: '.git', text: '*' },
      ]).rules,
    ).toEqual([])
    expect(paths([file('a.txt')], [{ dir: '/abs', text: '*' }])).toEqual(['a.txt'])
  })

  it('canvasReadable agrees with what canvasEntries lists as a file', () => {
    const gi = [{ dir: '', text: 'secret/\n*.key\n' }]
    expect(canvasReadable('index.html', gi)).toBe(true)
    expect(canvasReadable('a.key', gi)).toBe(false)
    expect(canvasReadable('secret/x.txt', gi)).toBe(false)
    expect(canvasReadable('.env', gi)).toBe(false)
    expect(canvasReadable('a/../b', gi)).toBe(false)
    expect(ignored(gitignoreRules(gi), 'secret', true)).toBe(true)
  })
})
