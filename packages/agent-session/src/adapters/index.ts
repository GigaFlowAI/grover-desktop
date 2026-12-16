import { agentAdapterDescriptorSchema, type AgentAdapter } from '../contracts/agent-adapter'
import { makeRegistry, type Registry } from '../contracts/registry'

// Every registered coding agent: one line per adapter, each in its own folder
// (`adapters/<id>/`), passing the adapter kit. Nothing else names an adapter. The fake agent is
// registered only in tests (`fakes/fake-agent/`).
export const ADAPTERS: readonly AgentAdapter[] = [
  // adapters:end
]

/** A registry of adapters: the production list, or a test's own (`[...ADAPTERS, FAKE_AGENT]`). */
export function makeAdapterRegistry(
  list: readonly AgentAdapter[] = ADAPTERS,
): Registry<AgentAdapter> {
  return makeRegistry('agent-adapter', list, {
    validate: { 1: (d) => agentAdapterDescriptorSchema.parse(d) },
  })
}
