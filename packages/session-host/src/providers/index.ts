import { makeRegistry, type Registry } from '@grover/agent-session'
import {
  providerCapabilities,
  providerIneligible,
  sandboxProviderDescriptorSchema,
  type SandboxProviderDescriptor,
  type SandboxProviderEntry,
} from '../contracts/sandbox-provider'

// Every registered sandbox provider: one line per provider, each in its own folder
// (`providers/<id>/`), passing the provider kit. SandboxHost reads capabilities and never names a
// provider. The fake provider is registered only in tests (`fakes/fake-provider/`).
export const PROVIDERS: readonly SandboxProviderEntry[] = [
  // providers:end
]

/** A registry of providers: the production list, or a test's own (`[...PROVIDERS, fakeProvider()]`). */
export function makeProviderRegistry(
  list: readonly SandboxProviderEntry[] = PROVIDERS,
): Registry<SandboxProviderEntry> {
  return makeRegistry('sandbox-provider', list, {
    validate: { 1: (d) => sandboxProviderDescriptorSchema.parse(d) },
    // A provider SandboxHost could not run a session on is refused, not greyed: nothing could use it.
    ineligible: (d) => providerIneligible(providerCapabilities(d as SandboxProviderDescriptor)),
  })
}
