import { BRIDGE_CHANNELS, CAPABILITIES } from './bridge'
import { fakeBridgeHost } from '../fakes/bridge-host'
import type { PickBridge } from '../main/pick/picker'
import { buildApi } from '../preload/api'
import { PICK_CHUNK_BYTES, type Picked } from './pick'

// `pick@1`, one system dialog for files and folders. The page asks for
// the dialog and reads what the person picked in it; it never names a path on the computer.
const PICKED: Picked = {
  id: 'pick-1',
  items: [
    { kind: 'file', name: 'gas.csv', size: 3 },
    { kind: 'folder', name: 'Receipts', files: [{ path: 'March/gas.csv', size: 3 }], more: false },
    { kind: 'unread', name: 'gone.txt', was: 'file' },
  ],
}

function host() {
  const calls: unknown[] = []
  const pick: PickBridge = {
    choose: () => (calls.push('choose'), Promise.resolve(PICKED)),
    read: (o) => (calls.push(o), Promise.resolve(new Uint8Array([1, 2, 3]))),
    done: (id) => (calls.push(`done ${id}`), null),
    dropPage: () => undefined,
  }
  return { calls, host: fakeBridgeHost({ pick }) }
}

describe('the pick@1 contract (bridge 2.5.0)', () => {
  it('three calls, on a capability of its own', () => {
    expect(CAPABILITIES).toContain('pick@1')
    expect(
      Object.values(BRIDGE_CHANNELS)
        .filter((c) => c.capability === 'pick@1')
        .map((c) => c.channel)
        .sort(),
    ).toEqual(['grover:pick.choose@1', 'grover:pick.done@1', 'grover:pick.read@1'])
  })

  it('the page chooses, reads and lets go', async () => {
    const h = host()
    const { pick } = h.host.desktop()
    expect(await pick?.choose()).toEqual(PICKED)
    expect(await pick?.read({ id: 'pick-1', item: 1, path: 'March/gas.csv', offset: 0 })).toEqual(
      new Uint8Array([1, 2, 3]),
    )
    await pick?.done('pick-1')
    expect(h.calls).toEqual([
      'choose',
      { id: 'pick-1', item: 1, path: 'March/gas.csv', offset: 0 },
      'done pick-1',
    ])
  })

  it('choosing takes nothing, so a page can’t say where the dialog opens or what it takes', async () => {
    const h = host()
    for (const args of [{ path: '/etc' }, { defaultPath: '/' }, '/etc'])
      expect(await h.host.invoke(BRIDGE_CHANNELS.pickChoose.channel, args)).toEqual({
        code: 'invalid',
      })
    expect(h.calls).toEqual([])
  })

  it('a tab, a canvas or a frame inside the app is refused every call', async () => {
    const h = host()
    for (const sender of [h.host.tab, h.host.iframe]) {
      const { pick } = h.host.desktop(sender)
      await expect(pick?.choose()).rejects.toEqual({ code: 'origin' })
      await expect(pick?.read({ id: 'pick-1', item: 0, offset: 0 })).rejects.toEqual({
        code: 'origin',
      })
      await expect(pick?.done('pick-1')).rejects.toEqual({ code: 'origin' })
    }
    expect(h.calls).toEqual([])
  })

  it('no answer carries a path on the computer, and a piece is bounded', () => {
    const { answer } = BRIDGE_CHANNELS.pickChoose.schema
    expect(answer.safeParse(PICKED).success).toBe(true)
    expect(answer.safeParse(null).success).toBe(true)
    const [file] = PICKED.items
    expect(
      answer.safeParse({ id: 'pick-1', items: [{ ...file, root: '/Users/mo' }] }).success,
    ).toBe(false)
    const piece = BRIDGE_CHANNELS.pickRead.schema.answer
    expect(piece.safeParse(new Uint8Array(PICK_CHUNK_BYTES)).success).toBe(true)
    expect(piece.safeParse(new Uint8Array(PICK_CHUNK_BYTES + 1)).success).toBe(false)
  })
})

describe('a file’s bytes are not looked through for an error', () => {
  it('a full 4 MB piece passes the app and the page quickly', async () => {
    const piece = new Uint8Array(PICK_CHUNK_BYTES).fill(7)
    const pick: PickBridge = {
      choose: () => Promise.resolve(null),
      read: () => Promise.resolve(piece),
      done: () => null,
      dropPage: () => undefined,
    }
    const page = fakeBridgeHost({ pick }).desktop().pick
    const from = performance.now()
    const got = await page?.read({ id: 'pick-1', item: 0, offset: 0 })
    // A few ms; over two seconds when every byte was read as a field.
    expect(performance.now() - from).toBeLessThan(500)
    expect(got?.byteLength).toBe(PICK_CHUNK_BYTES)
  })
})

describe('only a Mac has the one dialog', () => {
  const io = { invoke: () => Promise.resolve(null), subscribe: () => () => undefined }

  it('the page finds `pick` on a Mac and none on Windows or Linux', () => {
    expect(buildApi(io, { shell: '1.2.3', platform: 'darwin' }).pick).toBeDefined()
    for (const platform of ['win32', 'linux'] as const)
      expect(buildApi(io, { shell: '1.2.3', platform })).not.toHaveProperty('pick')
  })

  it('a shell with no picker answers unsupported', async () => {
    const h = fakeBridgeHost()
    expect(await h.invoke(BRIDGE_CHANNELS.pickChoose.channel, undefined)).toEqual({
      code: 'unsupported',
    })
  })
})
