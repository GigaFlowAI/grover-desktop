// For tests only (`@grover/agent-session/testing`): the fakes, never registered in a production
// list (`adapters/index.ts`, `stores/index.ts`; a spec registers the fake it needs in a registry
// of its own), how a kit spec runs (`kitRun`), and the SessionHost@1 kit with what a host
// spawns the agent with (`fakeSpawn`), so each host's own package runs the kit over its host.
export { FAKE_AGENT } from './fakes/fake-agent'
export { FAKE_STORE, fakeStore } from './fakes/fake-store'
export { FakeHost, type FakeHostOptions } from './fakes/fake-host'
export { fakeAgentHost, FAKE_AGENT_OFFLINE } from './fakes/fake-agent-host'
export { fakeSpawn } from './fakes/fake-spawn'
export { MemorySink } from './kits/memory-sink'
export {
  SESSION_HOST_METHODS,
  sessionHostKit,
  type SessionHostHarness,
  type Spawned,
} from './kits/session-host.kit'
export {
  KIT_LIVE_ENV,
  KIT_LIVE_REFUSE_ENV,
  kitRun,
  KitRunRefused,
  kitTargets,
  type KitRun,
} from './kit-run'
