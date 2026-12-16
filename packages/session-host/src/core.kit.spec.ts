import { makeAdapterRegistry, ADAPTERS, type AgentAdapter } from '@grover/agent-session'
import {
  FAKE_AGENT,
  FAKE_STORE,
  sessionHostKit,
  type SessionHostHarness,
} from '@grover/agent-session/testing'
import { CoreTestHost } from './testing'

// the SessionHost@1 kit over the host core itself, through the thin test host
// (the core over the fake PTY source), on both kinds. LocalHost and SandboxHost are the same core
// over another source, and run this kit with their own harness when they land.

const { mcp, toolLimit, instructions, firstTurn, idle, nudgeInput, ...bare } = FAKE_AGENT.descriptor
void [toolLimit, instructions, firstTurn, idle, nudgeInput]

/** Eligible, but every other capability at its weakest and no key for a sandbox. */
const WEAK_AGENT: AgentAdapter = {
  ...FAKE_AGENT,
  descriptor: { ...bare, mcp, id: 'fake-agent-weak', credentials: [{ kind: 'own-login' }] },
}

/** No MCP client a session can use. */
const OFFLINE_AGENT: AgentAdapter = {
  ...FAKE_AGENT,
  descriptor: { ...bare, id: 'fake-agent-offline' },
}

const adapters = makeAdapterRegistry([...ADAPTERS, FAKE_AGENT, WEAK_AGENT, OFFLINE_AGENT])

const harness = (kind: 'local' | 'sandbox'): SessionHostHarness<CoreTestHost> => ({
  make: () => new CoreTestHost({ adapters, store: FAKE_STORE, kind }),
  adapters,
  agent: FAKE_AGENT.descriptor.id,
  weakAgent: WEAK_AGENT.descriptor.id,
  ineligibleAgent: OFFLINE_AGENT.descriptor.id,
  idle: (host, id) => Promise.resolve(host.agentIdle(id)),
  nudgesSeen: (host, id) => Promise.resolve(host.nudgesTyped(id)),
  advance: (host, ms) => Promise.resolve(host.advance(ms)),
  logs: (host) => host.logLines,
  holdsWorkspace: (host, id) => Promise.resolve(host.holdsWorkspace(id)),
  spawned: (host, id) => Promise.resolve(host.spawned(id)),
})

sessionHostKit('The host core (local)', harness('local'))
sessionHostKit('The host core (sandbox)', harness('sandbox'))
