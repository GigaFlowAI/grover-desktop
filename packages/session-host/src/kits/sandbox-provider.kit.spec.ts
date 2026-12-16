import { kitRun, KitRunRefused, kitTargets } from '@grover/agent-session/testing'
import { makeProviderRegistry, PROVIDERS } from '../providers'
import { fakeProvider } from '../testing'
import { providerKitOptions, sandboxProviderKit } from './sandbox-provider.kit'

// the provider kit over every registered provider, recorded unless
// `GROVER_AGS_KIT_LIVE=<id>` names one (in a Linux sandbox only). The fake is registered here only, and its
// capabilities are settable: it also runs at its weakest and at a mix, so every `none` and every
// fallback path of the kit runs.
const run = kitRun(process.env, process.platform)
const registry = makeProviderRegistry([...PROVIDERS, fakeProvider()])

describe('the SandboxProvider@1 kit (every method and capability) runs over the registry', () => {
  it('the fake provider is registered only in tests', () => {
    expect(PROVIDERS.map((p) => p.descriptor.id)).not.toContain(fakeProvider().descriptor.id)
    expect(registry.ids()).toContain(fakeProvider().descriptor.id)
  })

  it('a recorded run opens a provider over its recording, and refuses one that has none', () => {
    const { recorded: _none, ...live } = fakeProvider()
    void _none
    expect(() => providerKitOptions({ mode: 'recorded' }, live, {})).toThrow(KitRunRefused)
    const opened: string[] = []
    const entry = {
      ...fakeProvider(),
      open: () => {
        opened.push('live')
        return fakeProvider().open(() => undefined)
      },
    }
    providerKitOptions({ mode: 'recorded' }, entry, {}).open()
    expect(opened).toEqual([])
  })

  it('a live run hands the provider only the secrets it declares', () => {
    const seen: (string | undefined)[] = []
    const base = fakeProvider()
    const entry = {
      ...base,
      descriptor: { ...base.descriptor, secrets: ['FAKE_PROVIDER_KEY'] },
      open: (read: (name: string) => string | undefined) => {
        seen.push(read('FAKE_PROVIDER_KEY'), read('OTHER_PROVIDER_KEY'))
        return base.open(read)
      },
    }
    const env = { FAKE_PROVIDER_KEY: 'k', OTHER_PROVIDER_KEY: 'o' }
    providerKitOptions({ mode: 'live', id: 'fake' }, entry, env).open()
    expect(seen).toEqual(['k', undefined])
  })
})

for (const entry of kitTargets(run, registry.all()))
  sandboxProviderKit(entry, providerKitOptions(run, entry, process.env))

if (run.mode === 'recorded') {
  // The weakest a provider can be and still host a session: one uid, no way in or out but its PTY.
  const weakest = fakeProvider({
    egress: 'none',
    users: 'single',
    pty: 'native',
    pause: 'none',
    reach: 'pty-only',
    template: 'none',
    maxRunMs: 3_600_000,
    renew: false,
    authInjection: 'file',
    maxConcurrent: 1,
  })
  sandboxProviderKit(weakest, {
    ...providerKitOptions(run, weakest, {}),
    label: 'fake at its weakest',
  })
  const mixed = fakeProvider({
    egress: 'allow-list',
    users: 'multi',
    pty: 'none',
    pause: 'filesystem',
    reach: 'tunnel',
    template: 'image',
    renew: false,
    maxConcurrent: 2,
  })
  sandboxProviderKit(mixed, { ...providerKitOptions(run, mixed, {}), label: 'fake, mixed' })
}
