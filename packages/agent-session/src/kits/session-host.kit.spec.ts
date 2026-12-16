import { ADAPTERS, makeAdapterRegistry } from '../adapters'
import type { AgentAdapter } from '../contracts/agent-adapter'
import { HostRefused, type StartSpec } from '../contracts/session-host'
import { FAKE_AGENT, FAKE_STORE, FakeHost } from '../testing'
import { sessionHostKit, type SessionHostHarness } from './session-host.kit'

// the host kit over FakeHost (in memory) on both kinds. LocalHost and SandboxHost
// run this same kit with their own harness when they land.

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

const harness = (kind: 'local' | 'sandbox'): SessionHostHarness<FakeHost> => ({
  make: () => new FakeHost({ adapters, store: FAKE_STORE, kind }),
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

sessionHostKit('FakeHost (local)', harness('local'))
sessionHostKit('FakeHost (sandbox)', harness('sandbox'))

const start = (agent: string): StartSpec => ({
  agent,
  chat: { id: 'chat-busy', name: 'Busy chat' },
  seed: { chatId: 'chat-busy', version: 0, files: [] },
  size: { cols: 80, rows: 24 },
  mcpUrl: 'https://grover.example.test/api/v1/mcp',
  prompts: { instructions: 'i', firstTurn: 'f' },
})

describe('FakeHost at its own limit', () => {
  it('a host at its limit of sessions refuses start with busy, and takes one again after a stop', async () => {
    const host = new FakeHost({ adapters, store: FAKE_STORE, kind: 'sandbox', maxSessions: 1 })
    const first = await host.start(start(FAKE_AGENT.descriptor.id))
    const refused = host.start(start(FAKE_AGENT.descriptor.id))
    await expect(refused).rejects.toBeInstanceOf(HostRefused)
    await expect(refused).rejects.toMatchObject({ code: 'busy' })
    await host.stop(first.sessionId)
    await expect(host.start(start(FAKE_AGENT.descriptor.id))).resolves.toMatchObject({
      host: { kind: 'sandbox' },
    })
  })
})
