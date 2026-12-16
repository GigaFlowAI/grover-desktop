// @grover/session-host: the host side of agent sessions. The host core (`HostCore`) over the
// internal PtySource it is given, and the versioned SandboxProvider@1 contract and its registry.
// The provider kit and the fakes are not exported (`src/kits/`, and `src/testing.ts` for tests).
export * from './contracts/sandbox-provider'
export type { PtyProcess, PtySource, PtySpawn } from './contracts/pty-source'
export { HostCore } from './core'
export {
  systemClock,
  type CoreClock,
  type CoreSessionSpec,
  type HostCoreOptions,
} from './core-parts'
export { makeProviderRegistry, PROVIDERS } from './providers'
