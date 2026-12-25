import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { MessagesStatus } from '@grover/device-protocol'
import { createTextsControl, type MessagesControl, type PartStatus } from '../../messages/setup'
import type { TextsSetup } from '../../setup/setup'
import { BUILD } from '../../shell/build-flavour'
import { settleSigner } from '../../updates/signer-move'
import { UPDATE_STATE_DIR } from '../../updates/update-run'
import type { CapabilityProvider, MenuEntry, ProviderContext } from '../types'
import { controlSocketPathFor, createControlClient } from './control'
import { appPathFrom, createListenerCheck, loadListenerNative, partPathFrom } from './listener'
import { loginItems } from './login-item'
import { textsEntries } from './manifest'
import { PANE_URLS } from './panes'
import { createTexts, type Texts, type TextsSwitch } from './texts'

// the macOS provider: `texts.read`,
// `texts.send`, `texts.watch`, run by the Messages part (the nested login item that holds Full
// Disk Access). The registry imports this file only on macOS, after the one platform check; it is
// the only importer of the files beside it (`import-fence.rules.spec.ts`). Electron is required
// inside `createProvider`, so a Jest spec that imports this file never loads it.

/** What the provider is made of, so a spec builds one without Electron or a Mac. */
export interface MacosParts {
  readonly texts: Texts
  /** the app opens at login once the person connects this Mac. */
  readonly openAppAtLogin: () => void
  /** the running `Grover.app`: the drag tile (macOS credits the part's grants to it). */
  readonly appPath: string
  /** Whether this build ships the part (a dev build may not): no part, nothing to turn on or drag. */
  readonly partExists: () => boolean
}

/**
 * the part as `setup@1` reads it, from texts' own state. Only states and
 * permissions cross; macOS doesn't tell the part whether it may run in the background or who else
 * holds Full Disk Access, so those stay `unknown` and false.
 */
export function messagesControlOf(texts: Texts, partExists: () => boolean): MessagesControl {
  // a part that answers but isn't paired (revoked, ended, or its pairing cleared with the old
  // signer) isn't running texts and never will by itself: off, so setup offers to turn them on.
  const unpaired = (s: MessagesStatus | null): boolean =>
    s !== null && (s.state === 'unpaired' || s.state === 'ended')
  // why texts that are on don't answer.
  const problemOf = (s: MessagesStatus | null): PartStatus['problem'] => {
    if (s !== null || !texts.isOn()) return undefined
    return texts.untrusted() ? 'helper_untrusted' : 'helper_not_answering'
  }
  const partStatus = (s: MessagesStatus | null): PartStatus => ({
    ...(problemOf(s) ? { problem: problemOf(s)! } : {}),
    enabled: texts.isOn() && !unpaired(s),
    running: s !== null && !unpaired(s),
    paused: s?.paused ?? false,
    fullDiskAccess: s?.permissions.full_disk_access ?? 'unknown',
    automation: s?.permissions.automation_messages ?? 'unknown',
    background: 'unknown',
    extraGrant: false,
    failed: texts.hasFailed(),
  })
  return {
    // While texts are on, a step waiting on a grant reads it now, not on the 30 s poll.
    status: async () => partStatus(texts.isOn() ? await texts.refresh() : texts.status()),
    async enable() {
      if (!partExists()) return 'unavailable'
      const r = await texts.enable()
      if (r.ok) return 'ok'
      if (r.why === 'not_signed_in' || r.why === 'not_paired') return 'not_paired'
      if (r.why === 'pair_declined') return 'declined'
      if (r.why === 'part_never_started') return 'part_not_started'
      return r.why === 'pair_refused' || r.why === 'no_code' ? 'refused' : 'failed'
    },
    async disable() {
      // A part that never confirms forgetting leaves texts on: say so, never "off".
      const r = await texts.disable()
      if (!r.ok) throw new Error(`texts_disable_${r.why}`)
    },
    async send(command) {
      if (command === 'pause' || command === 'resume') await texts.setPaused(command === 'pause')
      else if (command === 'show_exclusions') await texts.showExclusions()
      else await texts.checkAutomation()
    },
  }
}

/** setup@1's texts calls: turn on, the panes, the drag tile (the app). */
export function textsSetupOf(
  ctx: ProviderContext,
  texts: Texts,
  parts: Pick<MacosParts, 'appPath' | 'partExists'>,
): TextsSetup {
  return {
    ...createTextsControl(messagesControlOf(texts, parts.partExists)),
    openSettings: (pane) => ctx.openSystemSettings(PANE_URLS[pane]),
    async startDrag(item) {
      // `messages` (the protocol's only item) is the texts tile: the main app, which macOS credits
      // with the part's Full Disk Access. A build without the part has no texts.
      if (item !== 'messages' || !parts.partExists()) return { ok: false, why: 'unavailable' }
      return (await ctx.drag(parts.appPath)) ? { ok: true } : { ok: false, why: 'failed' }
    },
  }
}

export function providerFrom(ctx: ProviderContext, parts: MacosParts): CapabilityProvider {
  const { texts } = parts
  let openedAtLogin = false
  const onHost = (state: string): void => {
    if (state !== 'connected' || openedAtLogin) return
    openedAtLogin = true
    parts.openAppAtLogin()
  }
  // The host registers after the capabilities; watch for it until it exists.
  let offHost: (() => void) | null = null
  const watchHost = (): boolean => {
    const host = ctx.host()
    if (!host) return false
    offHost = host.onState(onHost)
    onHost(host.state())
    return true
  }
  const hostTimer = watchHost()
    ? null
    : setInterval(() => {
        if (watchHost() && hostTimer) clearInterval(hostTimer)
      }, 1000)
  hostTimer?.unref()

  const menu = (): MenuEntry[] => {
    if (!texts.isOn()) return []
    const paused = texts.status()?.paused ?? false
    return [
      {
        id: 'texts.pause',
        label: paused ? 'Resume Texts' : 'Pause Texts',
        click: () => void texts.setPaused(!paused),
      },
      {
        id: 'texts.exclusions',
        label: 'Chats Grover Never Reads…',
        click: () => void texts.showExclusions(),
      },
    ]
  }

  return {
    manifest: () => textsEntries(texts.isOn(), texts.status()),
    onChange: (fn) => texts.onChange(fn),
    // setup@1's texts calls: the bridge serves them, and the dev build's Developer menu.
    texts: textsSetupOf(ctx, texts, parts),
    menu,
    beforeReplace: () => texts.suspend(),
    afterKept: () => void texts.start().catch(() => ctx.log('texts_start_failed')),
    stop() {
      if (hostTimer) clearInterval(hostTimer)
      offHost?.()
      texts.stop()
      return Promise.resolve()
    },
  }
}

/** "Texts are on", kept in the app's user data (never anything about the texts themselves). */
function fileSwitch(dir: string): TextsSwitch {
  const file = join(dir, 'texts.json')
  const read = async (): Promise<{ on?: unknown; forgetOwed?: unknown }> => {
    try {
      return JSON.parse(await readFile(file, 'utf8')) as { on?: unknown; forgetOwed?: unknown }
    } catch {
      return {}
    }
  }
  const write = async (next: { on?: boolean; forgetOwed?: boolean }): Promise<void> => {
    const kept = await read()
    await mkdir(dir, { recursive: true })
    await writeFile(file, JSON.stringify({ ...kept, ...next }))
  }
  return {
    async get() {
      return (await read()).on === true
    },
    set: (on) => write({ on }),
    async forgetOwed() {
      return (await read()).forgetOwed === true
    },
    setForgetOwed: (forgetOwed) => write({ forgetOwed }),
  }
}

export function createProvider(ctx: ProviderContext): Promise<CapabilityProvider> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- see the note above
  const { app } = require('electron') as typeof import('electron')
  // the build's own part (its bundle id and folder), never the other flavour's.
  const { flavour } = BUILD
  const login = loginItems(app, flavour.messagesBundleId)
  // the addon ships at `Contents/Resources/listener-check.node`.
  const partPath = partPathFrom(process.resourcesPath)
  const appPath = appPathFrom(process.resourcesPath)
  const listener = createListenerCheck({
    native: loadListenerNative(join(process.resourcesPath, 'listener-check.node')),
    partPath,
    appPath,
    log: ctx.log,
  })
  const texts = createTexts({
    control: createControlClient({
      path: join(homedir(), controlSocketPathFor(flavour.supportFolder)),
      listener,
      log: ctx.log,
    }),
    login,
    host: ctx.host,
    switch: fileSwitch(app.getPath('userData')),
    appVersion: ctx.appVersion,
    log: ctx.log,
  })
  // The part may take a while to answer after a login; the app doesn't wait for it to start.
  // first, what an old "Grover Local" install left for the part to trip over.
  void settleSigner({
    resources: process.resourcesPath,
    dir: dirname(appPath),
    state: join(app.getPath('userData'), UPDATE_STATE_DIR),
    inApplications: app.isInApplicationsFolder(),
  })
    .then((moved) => {
      if (moved) ctx.log('signer_moved')
      return texts.start()
    })
    .catch(() => ctx.log('texts_start_failed'))
  return Promise.resolve(
    providerFrom(ctx, {
      texts,
      openAppAtLogin: () => login.openAppAtLogin(),
      appPath,
      partExists: () => existsSync(partPath),
    }),
  )
}
