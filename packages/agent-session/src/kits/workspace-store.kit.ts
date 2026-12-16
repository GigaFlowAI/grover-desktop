import { checkImplements, Unsupported } from '../contracts/implements'
import {
  STORE_MEMBERS,
  storeCapabilities,
  workspaceStoreDescriptorSchema,
  type WorkspaceSeed,
  type WorkspaceStore,
} from '../contracts/workspace-store'
import { memberNames } from './members'
import { MemorySink } from './memory-sink'

// The WorkspaceStore@1 conformance kit: every registered store passes it
// (`workspace-store.kit.spec.ts` loops over the registry). A store seeds exactly the files given,
// a `single` store refuses two, dispose leaves nothing, nothing reads a workspace back, and
// `onVersion` exists iff the store keeps a mirror and lays out exactly the new version.

const enc = new TextEncoder()
const seed = (files: Record<string, string>, version = 3): WorkspaceSeed => ({
  chatId: 'chat-kit',
  version,
  files: Object.entries(files).map(([path, text]) => ({ path, bytes: enc.encode(text) })),
})

export function workspaceStoreKit(store: WorkspaceStore, label?: string): void {
  const d = store.descriptor
  const caps = storeCapabilities(d)

  describe(`${label ?? d.id}: the WorkspaceStore@1 kit`, () => {
    it('the descriptor is valid WorkspaceStore@1 and declares a known major', () => {
      expect(() => workspaceStoreDescriptorSchema.parse(d)).not.toThrow()
      expect(checkImplements('workspace-store', d.implements).major).toBe(1)
    })

    it('prepare lays out exactly the seed’s files and says which', async () => {
      const sink = new MemorySink()
      const files =
        caps.files === 'tree'
          ? { 'canvas.html': '<p>v3</p>', 'parts/app.js': 'let n = 1' }
          : { 'canvas.html': '<p>v3</p>' }
      const ws = await store.prepare(sink, seed(files))
      expect(sink.contents()).toEqual(files)
      expect(ws).toEqual({ root: sink.root, paths: Object.keys(files).sort(), version: 3 })
    })

    it('a seed of no file lays out nothing (a chat with no version yet still gets a workspace)', async () => {
      const sink = new MemorySink()
      const ws = await store.prepare(sink, seed({}, 0))
      expect(sink.contents()).toEqual({})
      expect(ws.paths).toEqual([])
    })

    it('a single-file store refuses a seed of two files, writing nothing', async () => {
      if (caps.files !== 'single') return
      const sink = new MemorySink()
      await expect(
        store.prepare(sink, seed({ 'a.html': 'a', 'b.html': 'b' })),
      ).rejects.toBeInstanceOf(Unsupported)
      expect(sink.contents()).toEqual({})
    })

    it('a seed path that would leave the workspace is refused, writing nothing', async () => {
      const sink = new MemorySink()
      for (const path of ['../escape.html', '/etc/x', 'a/../../b'])
        await expect(store.prepare(sink, seed({ [path]: 'x' }))).rejects.toThrow()
      expect(sink.contents()).toEqual({})
    })

    it('dispose leaves nothing behind', async () => {
      const sink = new MemorySink()
      const ws = await store.prepare(sink, seed({ 'canvas.html': 'x' }))
      await store.dispose(sink, ws)
      expect(sink.contents()).toEqual({})
    })

    it('no member reads a workspace back', () => {
      const own = store as unknown as Record<string, unknown>
      const extra = memberNames(store).filter(
        (m) =>
          typeof own[m] === 'function' &&
          !(STORE_MEMBERS as readonly string[]).includes(m) &&
          !m.startsWith('_'),
      )
      expect(extra).toEqual([])
    })

    it('onVersion exists iff the store keeps a mirror, and lays the new version out', async () => {
      expect(typeof store.onVersion === 'function').toBe(caps.history === 'mirror')
      if (!store.onVersion) return
      const sink = new MemorySink()
      const ws = await store.prepare(sink, seed({ 'canvas.html': 'v3' }))
      const next = await store.onVersion(sink, ws, seed({ 'canvas.html': 'v4' }, 4))
      expect(next.version).toBe(4)
      expect(sink.contents()['canvas.html']).toBe('v4')
    })

    it('onVersion drops a file the new version no longer has', async () => {
      if (!store.onVersion) return
      const sink = new MemorySink()
      const ws = await store.prepare(sink, seed({ 'old.html': 'v3' }))
      const next = await store.onVersion(sink, ws, seed({ 'canvas.html': 'v4' }, 4))
      expect(sink.contents()).toEqual({ 'canvas.html': 'v4' })
      expect(next.paths).toEqual(['canvas.html'])
    })
  })
}
