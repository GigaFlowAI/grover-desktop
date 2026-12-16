import { kitRun, kitTargets } from '../kit-run'
import { makeStoreRegistry, STORES } from '../stores'
import { FAKE_STORE, fakeStore } from '../testing'
import { workspaceStoreKit } from './workspace-store.kit'

// the store kit over every registered store; the fake store is added here only. Its
// capabilities are settable, so it also runs as a tree store with a mirror (the kit's other paths).
const run = kitRun(process.env, process.platform)
const registry = makeStoreRegistry([...STORES, FAKE_STORE])

describe('the WorkspaceStore@1 kit (prepare, dispose, no read-back) runs over the registry', () => {
  it('the fake store is registered only in tests', () => {
    expect(STORES.map((s) => s.descriptor.id)).not.toContain(FAKE_STORE.descriptor.id)
    expect(registry.ids()).toContain(FAKE_STORE.descriptor.id)
  })
})

for (const store of kitTargets(run, registry.all())) workspaceStoreKit(store)

if (run.mode === 'recorded')
  workspaceStoreKit(fakeStore({ files: 'tree', history: 'mirror' }), 'fake, tree with a mirror')
