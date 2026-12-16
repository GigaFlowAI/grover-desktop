import { Unsupported } from '../../contracts/implements'
import { isInsideRoot } from '../../contracts/paths'
import type {
  FileSink,
  StoreCapabilities,
  Workspace,
  WorkspaceSeed,
  WorkspaceStore,
} from '../../contracts/workspace-store'

// The fake workspace store (tests only). Writes a seed through whatever sink it is given; its
// capabilities are settable so the store kit runs its tree and mirror paths too.

const ID = 'fake'

const check = (seed: WorkspaceSeed, files: StoreCapabilities['files']): void => {
  if (files === 'single' && seed.files.length > 1)
    throw new Unsupported('workspace-store', ID, 'lay out more than one file')
  for (const f of seed.files)
    if (!isInsideRoot(f.path))
      throw new Error(`seed path ${JSON.stringify(f.path)} leaves the workspace`)
}

const layOut = async (sink: FileSink, seed: WorkspaceSeed): Promise<Workspace> => {
  for (const f of seed.files) await sink.write(f.path, f.bytes, 0o644)
  return { root: sink.root, paths: seed.files.map((f) => f.path).sort(), version: seed.version }
}

export function fakeStore(capabilities: Partial<StoreCapabilities> = {}): WorkspaceStore {
  const files = capabilities.files ?? 'single'
  const history = capabilities.history ?? 'none'
  const store: WorkspaceStore = {
    descriptor: {
      id: ID,
      implements: { contract: 'workspace-store', major: 1, minor: 0 },
      capabilities: { files, history },
    },
    prepare: async (sink, seed) => {
      check(seed, files)
      return layOut(sink, seed)
    },
    dispose: (sink) => sink.clear(),
  }
  if (history !== 'mirror') return store
  return {
    ...store,
    onVersion: async (sink, workspace, seed) => {
      check(seed, files)
      const kept = new Set(seed.files.map((f) => f.path))
      for (const path of workspace.paths) if (!kept.has(path)) await sink.remove(path)
      return layOut(sink, seed)
    },
  }
}

export const FAKE_STORE: WorkspaceStore = fakeStore()
