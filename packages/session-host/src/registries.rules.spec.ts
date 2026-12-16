import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { RegistryError } from '@grover/agent-session'
import { makeProviderRegistry, PROVIDERS } from './providers'
import { fakeProvider } from './testing'

// one registry of sandbox providers, keyed by id, duplicates refused; each provider is
// one folder named by its id; the production list holds no fake.

describe('the provider registry', () => {
  it('a duplicate provider id is refused; an unknown one names the registered', () => {
    expect(() => makeProviderRegistry([fakeProvider(), fakeProvider()])).toThrow(RegistryError)
    const r = makeProviderRegistry([fakeProvider()])
    expect(() => r.require('nope')).toThrow(/registered: fake/)
  })

  it('each registered provider is its own folder; the production list holds no fake', () => {
    const dir = join(__dirname, 'providers')
    const folders = readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory())
    expect(PROVIDERS.map((p) => p.descriptor.id)).toEqual(folders)
    for (const id of makeProviderRegistry().ids()) expect(id).not.toMatch(/^fake/)
  })
})
