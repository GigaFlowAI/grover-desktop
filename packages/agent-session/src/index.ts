// @grover/agent-session: the versioned contracts of agent sessions (AgentAdapter@1, SessionHost@1,
// WorkspaceStore@1), their registries and the tab protocol. Conformance kits, the kit-run switch
// and the fakes are not exported here: kits live in `src/kits/`, and tests reach the fakes and
// `kitRun` through `src/testing.ts` (`@grover/agent-session/testing`).
export * from './contracts/implements'
export * from './contracts/registry'
export * from './contracts/paths'
export * from './contracts/agent-adapter'
export * from './contracts/workspace-store'
export * from './contracts/tab-protocol'
export * from './contracts/session-host'
export { ADAPTERS, makeAdapterRegistry } from './adapters'
export { STORES, makeStoreRegistry } from './stores'
