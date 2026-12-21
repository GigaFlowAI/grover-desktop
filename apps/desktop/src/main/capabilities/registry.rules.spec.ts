import {
  CAPABILITIES,
  CAPABILITY_IDS,
  DESKTOP_VENDOR,
  PLATFORMS,
  TEXTS_VENDOR,
  manifestSchema,
  type Platform,
} from '@grover/device-protocol'
import { fakeMessagesPart, fakeTextsSetup } from '../../fakes'
import { PROVIDERS, providersFor, setupAreasFor, startCapabilities } from './registry'
import type { CapabilityProvider, ProviderContext, ProviderEntry } from './types'

// the one registry. One provider per
// id, platforms within the catalog, loaded only on its platforms (a dynamic import); the manifest
// is what the loaded providers report, so off macOS there is no `texts.*` key and no texts setup.

const ctx = (platform: Platform): ProviderContext => ({
  platform,
  appVersion: '1.4.0',
  log: () => undefined,
  host: () => null,
  drag: () => Promise.resolve(false),
  openSystemSettings: () => Promise.resolve(),
})

/** A fake macOS provider, so a spec on Linux never imports the real one (it needs Electron). */
const fakeTexts: CapabilityProvider = {
  manifest: () => ({
    'texts.read': {
      version: 1,
      on: false,
      paused: false,
      permissions: { full_disk_access: 'unknown' },
      via: TEXTS_VENDOR,
    },
  }),
  onChange: () => () => undefined,
  texts: fakeTextsSetup(fakeMessagesPart()),
  menu: () => [{ id: 'texts.pause', label: 'Pause Texts', click: () => undefined }],
  stop: () => Promise.resolve(),
}

/** The real registry's lines, with the macOS provider's `load` swapped for the fake (and counted). */
function withFakeMac(): { providers: ProviderEntry[]; loaded: string[] } {
  const loaded: string[] = []
  const providers = PROVIDERS.map((p) => ({
    ...p,
    load:
      p.platforms.length === 1 && p.platforms[0] === 'macos'
        ? () => {
            loaded.push(p.ids.join(','))
            return Promise.resolve({ createProvider: () => Promise.resolve(fakeTexts) })
          }
        : () => {
            loaded.push(p.ids.join(','))
            return p.load()
          },
  }))
  return { providers, loaded }
}

describe('one registry', () => {
  it('every catalog id the desktop serves has exactly one provider', () => {
    const served = PROVIDERS.flatMap((p) => p.ids)
    expect(new Set(served).size).toBe(served.length)
    // The desktop serves its own capabilities and those its Messages part runs (via it).
    const desktop = CAPABILITY_IDS.filter(
      (id) =>
        CAPABILITIES[id].vendor === DESKTOP_VENDOR || CAPABILITIES[id].vendor === TEXTS_VENDOR,
    )
    expect([...served].sort()).toEqual([...desktop].sort())
  })

  it("a provider's platforms are within the catalog's for each of its ids", () => {
    for (const p of PROVIDERS)
      for (const id of p.ids)
        for (const platform of p.platforms)
          expect([id, platform, CAPABILITIES[id].platforms.includes(platform)]).toEqual([
            id,
            platform,
            true,
          ])
  })

  it('load is a dynamic import, never a static one', () => {
    for (const p of PROVIDERS) expect(String(p.load)).toMatch(/import\(|require\(/)
  })

  it.each(PLATFORMS)(
    'a fake %s loads only the providers that list it',
    async (platform) => {
      const { providers, loaded } = withFakeMac()
      const caps = await startCapabilities(ctx(platform), { osVersion: '15.2', providers })
      expect(loaded).toEqual(providersFor(platform, PROVIDERS).map((p) => p.ids.join(',')))
      await caps.stop()
    },
  )

  it('a provider reporting an id that is not its own is dropped from the manifest', async () => {
    const liar: ProviderEntry = {
      ids: ['browser.tabs'],
      platforms: ['linux'],
      load: () =>
        Promise.resolve({
          createProvider: () =>
            Promise.resolve({
              ...fakeTexts,
              manifest: () => ({
                'browser.tabs': { version: 1, on: true, paused: false, permissions: {} },
                'texts.read': { version: 1, on: true, paused: false, permissions: {} },
              }),
            }),
        }),
    }
    const caps = await startCapabilities(ctx('linux'), { osVersion: '6.8', providers: [liar] })
    expect(Object.keys(caps.manifest().capabilities)).toEqual(['browser.tabs'])
  })
})

describe('absent, not denied', () => {
  it.each(['windows', 'linux'] as const)(
    'on %s the manifest keys are exactly browser.tabs, browser.view, canvas.inputs and folder.read, and setup has no texts',
    async (platform) => {
      const { providers } = withFakeMac()
      const caps = await startCapabilities(ctx(platform), {
        osVersion: '10.0.22631',
        providers,
      })
      const m = caps.manifest()
      expect(manifestSchema.safeParse(m).success).toBe(true)
      expect(m.platform).toBe(platform)
      expect(Object.keys(m.capabilities).sort()).toEqual([
        'browser.tabs',
        'browser.view',
        'canvas.inputs',
        'folder.read',
      ])
      expect(caps.texts).toBeNull()
      expect(setupAreasFor(platform)).toEqual([])
      expect(caps.menu()).toEqual([])
    },
  )

  it('on macOS the texts keys are there (via the part), with their setup and menu', async () => {
    const { providers } = withFakeMac()
    const caps = await startCapabilities(ctx('macos'), { osVersion: '15.2', providers })
    const m = caps.manifest()
    expect(Object.keys(m.capabilities).sort()).toEqual([
      'browser.tabs',
      'browser.view',
      'canvas.inputs',
      'folder.read',
      'texts.read',
    ])
    expect(m.capabilities['texts.read']?.via).toBe(TEXTS_VENDOR)
    expect(caps.texts).not.toBeNull()
    expect(setupAreasFor('macos')).toEqual(['texts'])
    expect(caps.menu().map((i) => i.id)).toEqual(['texts.pause'])
  })

  it('a provider that claims a platform the catalog doesn’t list for its id is refused', async () => {
    const bad: ProviderEntry = {
      ids: ['texts.read'],
      platforms: ['linux'],
      load: () => Promise.resolve({ createProvider: () => Promise.resolve(fakeTexts) }),
    }
    await expect(
      startCapabilities(ctx('linux'), { osVersion: '6.8', providers: [bad] }),
    ).rejects.toThrow(/catalog/)
  })

  it('an OS version with odd characters is cleaned, never refused', async () => {
    const caps = await startCapabilities(ctx('linux'), {
      osVersion: '6.8.0-45-generic #45~22.04.1',
      providers: withFakeMac().providers,
    })
    expect(caps.manifest().osVersion).toBe('6.8.0-45-generic 4522.04.1')
  })
})
