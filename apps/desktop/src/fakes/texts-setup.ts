import type { SetupDragItem, SetupPane, SetupResult } from '@grover/device-protocol'
import { createTextsControl, type MessagesControl } from '../main/messages/setup'
import type { TextsSetup } from '../main/setup/setup'
import type { ProviderEntry } from '../main/capabilities/types'
import { PROVIDERS } from '../main/capabilities/registry'

// `setup@1`'s texts calls over an in-memory part,
// and the registry's lines with the macOS provider swapped for one that brings them, so a spec or
// the e2e on Linux runs the real registry without the real provider (it needs Electron and a Mac).

export interface FakeTextsSetupOptions {
  /** Records the pane (the real provider opens its fixed System Settings URL). */
  readonly openSettings?: (pane: SetupPane) => Promise<void>
  readonly startDrag?: (item: SetupDragItem) => Promise<SetupResult>
}

export function fakeTextsSetup(part: MessagesControl, o: FakeTextsSetupOptions = {}): TextsSetup {
  return {
    ...createTextsControl(part),
    openSettings: o.openSettings ?? (() => Promise.resolve()),
    startDrag: o.startDrag ?? (() => Promise.resolve({ ok: false, why: 'unavailable' })),
  }
}

/** The real registry's lines; the macOS one loads a provider that brings `texts` only. */
export function providersWithFakeTexts(texts: TextsSetup): ProviderEntry[] {
  return PROVIDERS.map((p) =>
    p.platforms.length === 1 && p.platforms[0] === 'macos'
      ? {
          ...p,
          load: () =>
            Promise.resolve({
              createProvider: () =>
                Promise.resolve({
                  manifest: () => ({}),
                  onChange: () => () => undefined,
                  texts,
                  stop: () => Promise.resolve(),
                }),
            }),
        }
      : p,
  )
}
