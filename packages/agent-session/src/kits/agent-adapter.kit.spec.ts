import { ADAPTERS, makeAdapterRegistry } from '../adapters'
import { kitRun, kitTargets } from '../kit-run'
import { FAKE_AGENT } from '../testing'
import { agentAdapterKit } from './agent-adapter.kit'
import { implementationFolder } from './folders'

// the adapter kit over every registered adapter; the fake agent is added here, in the
// test, and passes first. Adding an adapter adds no row: it joins the registry and runs.
const registry = makeAdapterRegistry([...ADAPTERS, FAKE_AGENT])

describe('the AgentAdapter@1 kit (descriptor and launch plan) runs over the registry', () => {
  it('the fake agent is registered only in tests', () => {
    expect(ADAPTERS.map((a) => a.descriptor.id)).not.toContain(FAKE_AGENT.descriptor.id)
    expect(registry.ids()).toContain(FAKE_AGENT.descriptor.id)
  })
})

for (const adapter of kitTargets(kitRun(process.env, process.platform), registry.all()))
  agentAdapterKit(adapter, { folder: implementationFolder('adapters', adapter.descriptor.id) })
