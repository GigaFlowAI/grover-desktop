import { makeRegistry, type Registry } from '../contracts/registry'
import { workspaceStoreDescriptorSchema, type WorkspaceStore } from '../contracts/workspace-store'

// Every registered workspace store: one line per store, each in its own folder (`stores/<id>/`),
// passing the store kit. The fake store is registered only in tests (`fakes/fake-store/`).
export const STORES: readonly WorkspaceStore[] = [
  // stores:end
]

/** A registry of stores: the production list, or a test's own (`[...STORES, FAKE_STORE]`). */
export function makeStoreRegistry(
  list: readonly WorkspaceStore[] = STORES,
): Registry<WorkspaceStore> {
  return makeRegistry('workspace-store', list, {
    validate: { 1: (d) => workspaceStoreDescriptorSchema.parse(d) },
  })
}
