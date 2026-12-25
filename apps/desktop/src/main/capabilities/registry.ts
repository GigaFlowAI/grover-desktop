import {
  CAPABILITIES,
  MANIFEST_VERSION,
  manifestSchema,
  osVersionSchema,
  type CapabilityId,
  type CapabilityState,
  type Manifest,
  type Platform,
} from '@grover/device-protocol'
import type { SetupArea } from '../../contracts/bridge'
import type { TextsSetup } from '../setup/setup'
import type {
  Capabilities,
  CapabilityProvider,
  MenuEntry,
  ProviderContext,
  ProviderEntry,
} from './types'

// the one registry. Every
// provider is one line `{ ids, platforms, load }`; `load` is a dynamic `import()`, so a provider
// for another OS is never evaluated. `startCapabilities(currentPlatform(), …)` loads only the
// providers that list the platform, and the manifest is what they report: on Windows and Linux
// there is no `texts.*` key at all (absent, not denied). Mac-only code lives under `macos/` and is
// imported only by `macos/provider.ts` (`import-fence.rules.spec.ts`).

export const PROVIDERS: readonly ProviderEntry[] = [
  {
    ids: ['browser.tabs', 'browser.view'],
    platforms: ['macos', 'windows', 'linux'],
    load: () => import('./tabs/provider'),
  },
  {
    // an agent session's working folder, read by the server.
    ids: ['folder.read'],
    platforms: ['macos', 'windows', 'linux'],
    load: () => import('./folder/provider'),
  },
  {
    // an ask's chat files placed in a shared session's folder.
    ids: ['canvas.inputs'],
    platforms: ['macos', 'windows', 'linux'],
    load: () => import('./inputs/provider'),
  },
  {
    ids: ['texts.read', 'texts.send', 'texts.watch'],
    platforms: ['macos'],
    setupAreas: ['texts'],
    load: () => import('./macos/provider'),
  },
]

export interface StartOptions {
  readonly osVersion: string
  readonly providers?: readonly ProviderEntry[]
}

/** The providers a platform loads, in registry order. */
export function providersFor(
  platform: Platform,
  providers: readonly ProviderEntry[] = PROVIDERS,
): ProviderEntry[] {
  return providers.filter((p) => p.platforms.includes(platform))
}

/**
 * the `setup@1` areas a platform's providers bring, without loading them: the
 * shell hands them to the preload as the window opens, before the registry starts.
 */
export function setupAreasFor(
  platform: Platform,
  providers: readonly ProviderEntry[] = PROVIDERS,
): SetupArea[] {
  return [...new Set(providersFor(platform, providers).flatMap((p) => p.setupAreas ?? []))]
}

/** An OS version the manifest accepts (Linux kernels and Windows builds carry odd characters). */
function osVersionOf(raw: string): string {
  const cleaned = raw.replace(/[^\w.+\-() ]/g, '').slice(0, 40)
  return osVersionSchema.safeParse(cleaned).success ? cleaned : 'unknown'
}

export async function startCapabilities(
  ctx: ProviderContext,
  opts: StartOptions,
): Promise<Capabilities> {
  const loaded: { entry: ProviderEntry; provider: CapabilityProvider }[] = []
  try {
    for (const entry of providersFor(ctx.platform, opts.providers)) {
      // a provider serves an id only on the platforms the catalog lists for it.
      if (entry.ids.some((id) => !CAPABILITIES[id].platforms.includes(ctx.platform)))
        throw new Error(`provider for ${entry.ids.join(',')} lists a platform the catalog doesn't`)
      const mod = await entry.load()
      loaded.push({ entry, provider: await mod.createProvider(ctx) })
    }
  } catch (e) {
    for (const { provider } of loaded) await provider.stop()
    throw e
  }
  const osVersion = osVersionOf(opts.osVersion)

  function manifest(): Manifest {
    const capabilities: Partial<Record<CapabilityId, CapabilityState>> = {}
    for (const { entry, provider } of loaded) {
      const entries = provider.manifest()
      // A provider reports only its own ids: anything else it says is dropped here.
      for (const id of entry.ids) {
        const state = entries[id]
        if (state) capabilities[id] = state
      }
    }
    // Strict send: the manifest is validated before anything sends it.
    return manifestSchema.parse({
      v: MANIFEST_VERSION,
      platform: ctx.platform,
      osVersion,
      appVersion: ctx.appVersion,
      capabilities,
    })
  }

  // setup@1's texts calls come from the one provider that brings them, or none.
  const withTexts = loaded.filter(({ provider }) => provider.texts)
  if (withTexts.length > 1) throw new Error('texts setup served twice')
  const texts: TextsSetup | null = withTexts[0]?.provider.texts ?? null

  return {
    manifest,
    onChange(fn) {
      const offs = loaded.map(({ provider }) => provider.onChange(fn))
      return () => offs.forEach((off) => off())
    },
    texts,
    menu: (): MenuEntry[] => loaded.flatMap(({ provider }) => [...(provider.menu?.() ?? [])]),
    beforeReplace: () => loaded.forEach(({ provider }) => provider.beforeReplace?.()),
    afterKept: () => loaded.forEach(({ provider }) => provider.afterKept?.()),
    async stop() {
      for (const { provider } of [...loaded].reverse()) await provider.stop()
    },
  }
}
