import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAPABILITIES, readFolderAnswer, type Manifest } from '@grover/device-protocol'
import { METHOD_NOT_FOUND } from '../../contracts/device'
import { rig, tabsManifest, type Rig } from '../device/testing'
import { createFolderReader } from './folder-reader'

// the device answers `folder.read`'s held methods on its
// socket, only while its own manifest has the capability ready, and never lists them.

const SESSION = 'as_3f2b1c0d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const withFolder = (): Manifest =>
  tabsManifest({
    capabilities: {
      'browser.tabs': { version: 1, on: true, paused: false, permissions: {} },
      'folder.read': {
        version: CAPABILITIES['folder.read'].version,
        on: true,
        paused: false,
        permissions: {},
      },
    },
  })

let r: Rig | undefined
let base: string
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'folder-rpc-'))
  mkdirSync(join(base, 'workspace'))
  writeFileSync(join(base, 'workspace', 'index.html'), '<p>Luis</p>')
})
afterEach(async () => {
  await r?.close()
  r = undefined
  rmSync(base, { recursive: true, force: true })
})

const start = async (manifest: Manifest): Promise<Rig> => {
  r = await rig({
    manifest: () => manifest,
    folder: createFolderReader({
      rootOf: (s) => (s === SESSION ? join(base, 'workspace') : null),
    }),
  })
  await r.pair()
  return r
}
const resultOf = (o: unknown): never =>
  (o as { message: { result: unknown } }).message.result as never

describe('folder.read on the device socket', () => {
  it('folder_list and folder_read answer through tools/call', async () => {
    const { socket } = await start(withFolder())
    const listed = await socket.call('tools/call', {
      name: 'folder_list',
      arguments: { session: SESSION },
    })
    expect(readFolderAnswer('folder_list', resultOf(listed))).toEqual({
      ok: true,
      value: { entries: [{ path: 'index.html', kind: 'file', size: 11 }], truncated: false },
    })
    const read = await socket.call('tools/call', {
      name: 'folder_read',
      arguments: { session: SESSION, path: 'index.html', maxBytes: 1024 },
    })
    expect(readFolderAnswer('folder_read', resultOf(read))).toEqual({
      ok: true,
      value: { size: 11, data: Buffer.from('<p>Luis</p>').toString('base64') },
    })
  })

  it('with folder.read absent from its manifest the device runs nothing', async () => {
    const { socket } = await start(tabsManifest())
    const o = (await socket.call('tools/call', {
      name: 'folder_list',
      arguments: { session: SESSION },
    })) as { message?: { error?: { code: number } } }
    expect(o.message?.error?.code).toBe(METHOD_NOT_FOUND)
  })

  it('tools/list never names a folder method', async () => {
    const { socket } = await start(withFolder())
    const m = (await socket.call('tools/list')) as {
      message?: { result?: { tools?: { name: string }[] } }
    }
    expect((m.message?.result?.tools ?? []).map((t) => t.name)).not.toEqual(
      expect.arrayContaining(['folder_list']),
    )
    expect(JSON.stringify(m)).not.toContain('folder_')
  })
})
