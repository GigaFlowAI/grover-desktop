import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CONTRACT_NAMES, ContractRefused, RegistryError } from '@grover/agent-session'
import {
  declaredSecrets,
  providerCapabilities,
  providerEligible,
  providerFallbacks,
  STRONGEST_PROVIDER,
  WEAKEST_PROVIDER,
  type ProviderCapabilities,
  type SandboxProviderEntry,
} from './contracts/sandbox-provider'
import { makeProviderRegistry } from './providers'
import { fakeProvider } from './testing'

// SandboxProvider@1 is a versioned contract like the other three; a registry
// refuses an unknown major; a capability left out reads as its weakest, which has a fallback.
// PtySource is internal and unversioned: no `implements`, no registry, no kit.

const withMajor = (major: number): SandboxProviderEntry => {
  const f = fakeProvider()
  return {
    ...f,
    descriptor: { ...f.descriptor, implements: { ...f.descriptor.implements, major } as never },
  }
}

const registryCode = (f: () => unknown): string => {
  try {
    f()
    return 'ok'
  } catch (e) {
    if (e instanceof RegistryError || e instanceof ContractRefused) return e.code
    throw e
  }
}

describe('SandboxProvider@1’s version', () => {
  it('a provider of an unknown major is refused at registration', () => {
    expect(() => makeProviderRegistry([withMajor(2)])).toThrow(ContractRefused)
    expect(makeProviderRegistry([withMajor(1)]).ids()).toEqual(['fake'])
  })

  it('a provider that leaves an enum capability out reads its weakest, each with its fallback', () => {
    const bare = fakeProvider().descriptor
    const numbers = { maxRunMs: 3_600_000, maxConcurrent: 1 }
    const weakest = providerCapabilities({ ...bare, capabilities: numbers })
    expect(weakest).toEqual({ ...WEAKEST_PROVIDER, ...numbers })
    expect(providerFallbacks(weakest).map((f) => f.capability)).toEqual([
      'egress',
      'users',
      'pty',
      'pause',
      'reach',
      'template',
      'authInjection',
      'maxRunMs',
      'renew',
      'maxConcurrent',
    ])
  })

  it('the numeric capabilities are required at @1.0: no number is a safe weakest', () => {
    const f = fakeProvider()
    for (const key of ['maxRunMs', 'maxConcurrent'] as const) {
      const capabilities: Record<string, unknown> = { ...f.descriptor.capabilities }
      delete capabilities[key]
      const entry = { ...f, descriptor: { ...f.descriptor, capabilities } } as SandboxProviderEntry
      expect({ key, code: registryCode(() => makeProviderRegistry([entry])) }).toEqual({
        key,
        code: 'malformed',
      })
    }
  })

  it('a provider whose capabilities leave the host core nowhere to run is not eligible, and is refused', () => {
    const at = (c: Partial<ProviderCapabilities>) =>
      providerEligible({ ...STRONGEST_PROVIDER, ...c })
    expect(at({})).toBe(true)
    // One uid: the host core runs beside the relay, on the provider's PTY.
    expect(at({ users: 'single' })).toBe(true)
    expect(at({ users: 'single', pty: 'none' })).toBe(false)
    // No provider PTY: the host core runs node-pty in the box, which must dial out or be reached.
    expect(at({ pty: 'none' })).toBe(true)
    expect(at({ pty: 'none', egress: 'none' })).toBe(true)
    expect(at({ pty: 'none', egress: 'none', reach: 'tunnel' })).toBe(true)
    expect(at({ pty: 'none', egress: 'none', reach: 'pty-only' })).toBe(false)
    expect(at({ egress: 'none', reach: 'pty-only' })).toBe(true)
    expect(at({ ...WEAKEST_PROVIDER })).toBe(false)
    expect(
      registryCode(() => makeProviderRegistry([fakeProvider({ users: 'single', pty: 'none' })])),
    ).toBe('ineligible')
    expect(
      registryCode(() =>
        makeProviderRegistry([fakeProvider({ pty: 'none', egress: 'none', reach: 'pty-only' })]),
      ),
    ).toBe('ineligible')
  })

  it('a provider is handed only the secrets its descriptor declares', () => {
    const d = { ...fakeProvider().descriptor, secrets: ['FAKE_PROVIDER_KEY'] }
    const read = declaredSecrets(d, { FAKE_PROVIDER_KEY: 'k', OTHER_PROVIDER_KEY: 'o' })
    expect(read('FAKE_PROVIDER_KEY')).toBe('k')
    expect(read('OTHER_PROVIDER_KEY')).toBeUndefined()
  })

  it('PtySource is internal and unversioned: no contract, no implements, no registry', () => {
    expect(CONTRACT_NAMES).not.toContain('pty-source')
    const source = readFileSync(join(__dirname, 'contracts/pty-source.ts'), 'utf8')
    expect(source).not.toMatch(/\bimplements\b\s*:/)
    const index = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    expect(index).toMatch(/export type \{ PtyProcess, PtySource, PtySpawn \}/)
    expect(index).not.toMatch(/PtySource.*Registry|makePty/)
  })
})
