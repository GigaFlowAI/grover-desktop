import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { canvasPath } from '../canvas-folder'
import { CAPABILITIES, capabilityOfMethod, capabilityOfTool } from '../capabilities'
import type { JsonValue } from '../json'
import {
  FOLDER_ANSWERS,
  FOLDER_INPUTS,
  FOLDER_LIMITS,
  FOLDER_METHODS,
  folderPath,
  folderResult,
  isFolderMethod,
  readFolderAnswer,
  type FolderMethod,
} from './folder'

// `folder.read`. The 1.5 fixtures
// are the calls the API sends and the answers the desktop gives; both sides read them as files.

const FIXTURES = join(__dirname, '..', '..', 'fixtures', '1.5')
const read = (p: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as Record<string, unknown>
const nameOf = (m: FolderMethod): string => m.replace(/_/g, '-')
const call = (m: FolderMethod) =>
  (read(`down/rpc-${nameOf(m)}.json`)['message'] as { params: { name: string; arguments: object } })
    .params
const result = (file: string) =>
  (read(`up/grover-desktop/${file}`)['message'] as { result: JsonValue }).result

describe('folder.read, held methods of the desktop', () => {
  it('every method is folder.read’s, held: none is a tool, so no allow-list or model can name one', () => {
    expect(CAPABILITIES['folder.read']).toMatchObject({
      version: 1,
      platforms: ['macos', 'windows', 'linux'],
      permissions: [],
      tools: [],
      frames: [],
      vendor: 'grover-desktop',
    })
    expect(CAPABILITIES['folder.read'].methods).toEqual(FOLDER_METHODS)
    expect(FOLDER_METHODS).toEqual(['folder_list', 'folder_read'])
    for (const m of FOLDER_METHODS) {
      expect(capabilityOfMethod(m)).toBe('folder.read')
      expect(capabilityOfTool(m)).toBeNull()
      expect(isFolderMethod(m)).toBe(true)
    }
    expect(isFolderMethod('folder_write')).toBe(false)
    expect(isFolderMethod('snapshot')).toBe(false)
  })

  it('read-only by shape: no method writes, moves or deletes', () => {
    for (const m of FOLDER_METHODS) expect(m).toMatch(/^folder_(list|read)$/)
  })

  it.each([...FOLDER_METHODS])(
    '%s has a call fixture and an answer fixture, both strict, read back by the server',
    (m) => {
      const c = call(m)
      expect(c.name).toBe(m)
      expect(FOLDER_INPUTS[m].safeParse(c.arguments).error).toBeUndefined()
      const r = result(`rpc-${nameOf(m)}-answer.json`) as { content: { text: string }[] }
      expect(
        FOLDER_ANSWERS[m].safeParse(JSON.parse(r.content[0]?.text ?? '')).error,
      ).toBeUndefined()
      expect(readFolderAnswer(m, r as never)).toMatchObject({ ok: true })
    },
  )
})

describe('a path inside the session folder, and nothing else', () => {
  it.each([
    ['index.html', 'index.html'],
    ['assets/style.css', 'assets/style.css'],
    ['a/b/c/d.json', 'a/b/c/d.json'],
  ])('%s is inside', (raw, out) => {
    expect(folderPath(raw)).toBe(out)
  })

  it.each([
    '',
    '/etc/passwd',
    '../outside.txt',
    'a/../../b',
    'a/./b',
    'a//b',
    'a/',
    'a\\b',
    'a\u0000b',
    'a\nb',
    '.env',
    '.git/config',
    'assets/.secret',
    '.claude/settings.json',
    'node_modules/x/index.js',
    'Node_Modules/x/index.js',
    'a/NODE_MODULES',
    'x'.repeat(FOLDER_LIMITS.pathChars + 1),
  ])('%j is refused', (raw) => {
    expect(folderPath(raw)).toBeNull()
  })

  it('the folder rule is the one canvas rule every host keeps', () => {
    expect(folderPath).toBe(canvasPath)
  })

  it('a call or a listing that names a path outside the folder does not parse', () => {
    const session = 'as_3f2b1c0d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
    for (const path of ['../x', '/x', '.env', 'node_modules/y'])
      expect(FOLDER_INPUTS.folder_read.safeParse({ session, path, maxBytes: 10 }).success).toBe(
        false,
      )
    const bad = folderResult({
      entries: [{ path: '../etc', kind: 'dir', size: null }],
      truncated: false,
    } as never)
    expect(readFolderAnswer('folder_list', bad as never)).toEqual({
      ok: false,
      code: 'unreadable',
    })
  })

  it('a read may ask to serve (`serve: true`), and nothing else', () => {
    const session = 'as_3f2b1c0d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
    const serve = read('down/rpc-folder-read-serve.json')['message'] as {
      params: { arguments: object }
    }
    expect(FOLDER_INPUTS.folder_read.safeParse(serve.params.arguments).success).toBe(true)
    for (const value of [false, 'true', 1, null])
      expect(
        FOLDER_INPUTS.folder_read.safeParse({ session, path: 'a', maxBytes: 1, serve: value })
          .success,
      ).toBe(false)
    // Serving still keeps the one path rule: no dot name, no node_modules.
    for (const path of ['.env', 'node_modules/a.js'])
      expect(
        FOLDER_INPUTS.folder_read.safeParse({ session, path, maxBytes: 1, serve: true }).success,
      ).toBe(false)
  })

  it('a session id is an id, never a path', () => {
    for (const session of ['../x', 'a/b', '', 'x'.repeat(101)])
      expect(FOLDER_INPUTS.folder_list.safeParse({ session }).success).toBe(false)
  })
})

describe('bounded', () => {
  it('the limits: 2000 entries, 16 levels, 300 characters, 1 MiB a read, 10 s a call', () => {
    expect(FOLDER_LIMITS).toEqual({
      entries: 2000,
      depth: 16,
      pathChars: 300,
      readBytes: 1024 * 1024,
      deadlineMs: 10_000,
    })
  })

  it('a read asks for 1 byte to 1 MiB; a listing holds at most 2000 entries', () => {
    const session = 'as_1'
    const ask = (maxBytes: number) =>
      FOLDER_INPUTS.folder_read.safeParse({ session, path: 'a', maxBytes }).success
    expect(ask(1)).toBe(true)
    expect(ask(FOLDER_LIMITS.readBytes)).toBe(true)
    expect(ask(0)).toBe(false)
    expect(ask(FOLDER_LIMITS.readBytes + 1)).toBe(false)
    const many = Array.from({ length: FOLDER_LIMITS.entries + 1 }, (_, i) => ({
      path: `f${i}`,
      kind: 'file' as const,
      size: 1,
    }))
    expect(FOLDER_ANSWERS.folder_list.safeParse({ entries: many, truncated: true }).success).toBe(
      false,
    )
  })

  it('one read’s answer, base64, fits the socket’s 2 MB frame', () => {
    expect(Math.ceil(FOLDER_LIMITS.readBytes / 3) * 4 + 64 * 1024).toBeLessThan(2_000_000)
  })
})

describe('the server reads an answer tolerantly, never throws', () => {
  it('a failure is read as its code; an unknown code is failed; junk is unreadable', () => {
    expect(readFolderAnswer('folder_read', result('rpc-folder-read-too-big.json'))).toEqual({
      ok: false,
      code: 'too_big',
    })
    expect(readFolderAnswer('folder_list', result('rpc-folder-list-no-folder.json'))).toEqual({
      ok: false,
      code: 'no_folder',
    })
    expect(
      readFolderAnswer('folder_list', folderResult({ code: 'melted' } as never, true) as never),
    ).toEqual({ ok: false, code: 'failed' })
    for (const junk of [null, 'x', { content: [] }, { content: [{ type: 'text', text: '{' }] }])
      expect(readFolderAnswer('folder_list', junk as never)).toEqual({
        ok: false,
        code: 'unreadable',
      })
  })

  it('a newer device’s extra fields are stripped, not refused', () => {
    const r = folderResult({ size: 1, data: 'YQ==', mtime: 5 } as never)
    expect(readFolderAnswer('folder_read', r as never)).toEqual({
      ok: true,
      value: { size: 1, data: 'YQ==' },
    })
  })
})
