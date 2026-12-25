import type { CapabilityId, CapabilityState, Manifest, Platform } from '@grover/device-protocol'
import type { SetupArea } from '../../contracts/bridge'
import type { Log } from '../compose'
import type { ChildPairResult } from '../device/child-pair'
import type { TextsSetup } from '../setup/setup'

// what a capability provider is. One
// provider serves one or more catalog ids on the platforms it lists; the registry loads it only on
// those (a dynamic import, after the one platform check). The manifest is built only from what the
// loaded providers report, so a capability this platform can't run is absent, never "denied".

/** The host device (this app's own device), as a provider sees it. */
export interface HostDevice {
  /** `connected` once this computer is signed in and its socket is up. */
  state(): 'unpaired' | 'connecting' | 'connected' | 'reconnect'
  onState(fn: (s: ReturnType<HostDevice['state']>) => void): () => void
  /** a one-use code for a child device's PKCE challenge, asked with the host's token. */
  childPair(vendor: string, challenge: string): Promise<ChildPairResult>
  /** Ends this computer's child device of a vendor at the server; false when it couldn't. */
  childEnd(vendor: string): Promise<boolean>
}

/** An item a provider adds to the app's menu (on macOS, under Grover). */
export interface MenuEntry {
  readonly id: string
  readonly label: string
  readonly enabled?: boolean
  readonly click: () => void
}

export interface ProviderContext {
  readonly platform: Platform
  /** The app's version, `x.y.z`: the manifest's `appVersion`, and the Messages part's check. */
  readonly appVersion: string
  readonly log: Log
  /** The host device once it runs; null before (the device module registers after this one). */
  readonly host: () => HostDevice | null
  /** drags a file out of the main view; false with no view to drag from. */
  readonly drag: (file: string) => Promise<boolean>
  /** opens a System Settings pane (`x-apple.systempreferences:` only). */
  readonly openSystemSettings: (url: string) => Promise<void>
}

export interface CapabilityProvider {
  /** The manifest entries for this provider's ids (only those; never another's). */
  manifest(): Partial<Record<CapabilityId, CapabilityState>>
  /** Fires when any entry may have changed; the device sends the whole manifest again. */
  onChange(fn: () => void): () => void
  /** `setup@1`'s texts calls, when it brings texts (the macOS provider). */
  readonly texts?: TextsSetup
  /** Its menu items, when it has any. */
  menu?(): readonly MenuEntry[]
  /** The app's bundle is about to be replaced by an update: let go of what runs from it. */
  beforeReplace?(): void
  /** It wasn't replaced after all: take it up again. */
  afterKept?(): void
  stop(): Promise<void>
}

/** A provider's module: what `load()` resolves to. */
export interface ProviderModule {
  createProvider(ctx: ProviderContext): Promise<CapabilityProvider>
}

/** One registry line: the ids it serves, where, and how to load it. */
export interface ProviderEntry {
  readonly ids: readonly CapabilityId[]
  readonly platforms: readonly Platform[]
  /** the `setup@1` areas it brings, known before it loads (for the preload). */
  readonly setupAreas?: readonly SetupArea[]
  readonly load: () => Promise<ProviderModule>
}

/** What the registry gives the rest of the app. */
export interface Capabilities {
  /** The whole manifest: platform, versions, and the loaded providers' entries. */
  manifest(): Manifest
  onChange(fn: () => void): () => void
  /** `setup@1`'s texts calls; null unless a loaded provider brings them (the macOS one). */
  readonly texts: TextsSetup | null
  menu(): readonly MenuEntry[]
  beforeReplace(): void
  afterKept(): void
  stop(): Promise<void>
}
