import type { AgentAdapter } from '../contracts/agent-adapter'
import type { HostKind } from '../contracts/session-host'
import { makeAdapterRegistry } from '../adapters'
import { FAKE_AGENT } from './fake-agent'
import { FakeHost } from './fake-host'
import { FAKE_STORE } from './fake-store'

// Tests only: a FakeHost with the fake agent and the fake store already registered, for a spec in
// the tab, the relay or the bridge, which may reach SessionHost@1 and the fakes but never a
// registry. `FAKE_AGENT_OFFLINE` is the fake agent with no MCP client: not eligible.

const { mcp, ...offline } = FAKE_AGENT.descriptor
void mcp

/** The fake agent without an MCP client: a start is refused `not-eligible`. */
export const FAKE_AGENT_OFFLINE: AgentAdapter = {
  ...FAKE_AGENT,
  descriptor: { ...offline, id: 'fake-agent-offline', name: 'Fake agent offline' },
}

export function fakeAgentHost(o: { kind?: HostKind; maxSessions?: number } = {}): FakeHost {
  return new FakeHost({
    adapters: makeAdapterRegistry([FAKE_AGENT, FAKE_AGENT_OFFLINE]),
    store: FAKE_STORE,
    ...(o.kind ? { kind: o.kind } : {}),
    ...(o.maxSessions !== undefined ? { maxSessions: o.maxSessions } : {}),
  })
}
