import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  SETUP_PANES,
  TEXTS_VENDOR,
  manifestSchema,
  readManifest,
  type MessagesStatus,
} from '@grover/device-protocol'
import { textsStatusOf } from '../../messages/setup'
import type { HostDevice, ProviderContext } from '../types'
import { appPathFrom } from './listener'
import { textsEntries } from './manifest'
import { PANE_URLS } from './panes'
import { messagesControlOf, providerFrom, textsSetupOf } from './provider'
import type { Texts } from './texts'

// the host's manifest lists texts.* `via: 'imessage'`, with
// `on`, `paused` and the permissions filled from the part's `status`; the server reads it as a
// host's (the `hosts` it may report for) and keeps every key.

const FIXTURES = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  '..',
  'packages',
  'device-protocol',
  'fixtures',
)
const status = (over: Partial<MessagesStatus> = {}): MessagesStatus => ({
  ...(
    JSON.parse(readFileSync(join(FIXTURES, 'control', 'answer-status.json'), 'utf8')) as {
      status: MessagesStatus
    }
  ).status,
  ...over,
})
const manifestOf = (caps: ReturnType<typeof textsEntries>) =>
  manifestSchema.parse({
    v: 1,
    platform: 'macos',
    osVersion: '15.2',
    appVersion: '1.4.0',
    capabilities: {
      'browser.tabs': { version: 1, on: true, paused: false, permissions: {} },
      ...caps,
    },
  })

const ctxOf = (
  host: ProviderContext['host'],
  drag: ProviderContext['drag'] = () => Promise.resolve(true),
  openSystemSettings: ProviderContext['openSystemSettings'] = () => Promise.resolve(),
): ProviderContext => ({
  platform: 'macos',
  appVersion: '1.4.0',
  log: () => undefined,
  host,
  drag,
  openSystemSettings,
})
const APP_PATH = appPathFrom('/Applications/Grover.app/Contents/Resources')
const PART = {
  appPath: APP_PATH,
  partExists: () => true,
}

function fakeTexts(over: Partial<Texts> = {}): Texts & { fire(): void } {
  const fns = new Set<() => void>()
  return {
    start: () => Promise.resolve(),
    enable: () => Promise.resolve({ ok: true }),
    disable: () => Promise.resolve({ ok: true }),
    setPaused: () => Promise.resolve(),
    showExclusions: () => Promise.resolve(),
    checkAutomation: () => Promise.resolve(),
    refresh: () => Promise.resolve(status()),
    isOn: () => true,
    status: () => status(),
    untrusted: () => false,
    onChange: (fn) => (fns.add(fn), () => void fns.delete(fn)),
    stop: () => undefined,
    suspend: () => undefined,
    hasFailed: () => false,
    fire: () => fns.forEach((f) => f()),
    ...over,
  }
}

describe('the host lists texts via the Messages part, from its status', () => {
  it("on, paused and each capability's permissions come from the status, via imessage", () => {
    const caps = textsEntries(true, status())
    expect(caps).toEqual({
      'texts.read': {
        version: 1,
        on: true,
        paused: false,
        permissions: { full_disk_access: 'granted' },
        via: TEXTS_VENDOR,
      },
      'texts.send': {
        version: 1,
        on: true,
        paused: false,
        permissions: { automation_messages: 'unknown' },
        via: TEXTS_VENDOR,
      },
      'texts.watch': {
        version: 1,
        on: true,
        paused: false,
        permissions: { full_disk_access: 'granted' },
        via: TEXTS_VENDOR,
      },
    })
    expect(textsEntries(true, status({ paused: true }))['texts.send']?.paused).toBe(true)
  })

  it('texts not turned on still lists them (the server knows this Mac can), off and unknown', () => {
    const caps = textsEntries(false, null)
    expect(Object.keys(caps)).toEqual(['texts.read', 'texts.send', 'texts.watch'])
    expect(caps['texts.read']).toEqual({
      version: 1,
      on: false,
      paused: false,
      permissions: { full_disk_access: 'unknown' },
      via: TEXTS_VENDOR,
    })
  })

  it('the server reads the host manifest as a host of imessage, and keeps every key', () => {
    const m = manifestOf(textsEntries(true, status()))
    const asHost = readManifest(m, {
      vendor: 'grover-desktop',
      hosts: [TEXTS_VENDOR],
    })
    expect(asHost.ok && Object.keys(asHost.manifest.capabilities)).toEqual([
      'browser.tabs',
      'texts.read',
      'texts.send',
      'texts.watch',
    ])
    expect(asHost.ok && asHost.ignored).toEqual([])
  })

  it('a status change fires onChange (the device resends)', () => {
    let s = status()
    const texts = fakeTexts({ status: () => s })
    const provider = providerFrom(
      ctxOf(() => null),
      { texts, openAppAtLogin: () => undefined, ...PART },
    )
    let fired = 0
    provider.onChange(() => fired++)
    s = status({ permissions: { full_disk_access: 'missing', automation_messages: 'unknown' } })
    texts.fire()
    expect(fired).toBe(1)
    expect(provider.manifest()['texts.read']?.permissions).toEqual({ full_disk_access: 'missing' })
    void provider.stop()
  })

  it('the app opens at login once the person connects this Mac, and only once', () => {
    let state: ReturnType<HostDevice['state']> = 'unpaired'
    const listeners = new Set<(s: typeof state) => void>()
    const host: HostDevice = {
      state: () => state,
      onState: (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
      childPair: () => Promise.resolve({ ok: false, why: 'unpaired' }),
      childEnd: () => Promise.resolve(false),
    }
    let opened = 0
    const provider = providerFrom(
      ctxOf(() => host),
      { texts: fakeTexts(), openAppAtLogin: () => opened++, ...PART },
    )
    expect(opened).toBe(0)
    state = 'connected'
    listeners.forEach((l) => l('connected'))
    listeners.forEach((l) => l('connected'))
    expect(opened).toBe(1)
    void provider.stop()
  })

  it('Pause and Chats Grover never reads are menu items while texts are on, none while off', () => {
    const on = providerFrom(
      ctxOf(() => null),
      { texts: fakeTexts(), openAppAtLogin: () => undefined, ...PART },
    )
    expect(on.menu?.().map((i) => i.label)).toEqual(['Pause Texts', 'Chats Grover Never Reads…'])
    const off = providerFrom(
      ctxOf(() => null),
      { texts: fakeTexts({ isOn: () => false }), openAppAtLogin: () => undefined, ...PART },
    )
    expect(off.menu?.()).toEqual([])
    void on.stop()
    void off.stop()
  })

  it('the provider puts no Turn On / Turn Off Texts in its menu (Developer › Turn on Texts does)', () => {
    for (const isOn of [true, false]) {
      const p = providerFrom(
        ctxOf(() => null),
        {
          texts: fakeTexts({ isOn: () => isOn }),
          openAppAtLogin: () => undefined,
          ...PART,
        },
      )
      expect((p.menu?.() ?? []).map((i) => i.label).filter((l) => /Turn/i.test(l))).toEqual([])
      void p.stop()
    }
    expect(readFileSync(join(__dirname, 'provider.ts'), 'utf8')).not.toContain('devSwitch')
  })
})

describe('setup@1 texts calls on macOS', () => {
  it('every pane has its fixed x-apple URL; openSettings opens it and nothing else', async () => {
    expect(Object.keys(PANE_URLS).sort()).toEqual([...SETUP_PANES].sort())
    for (const url of Object.values(PANE_URLS))
      expect(url).toMatch(/^x-apple\.systempreferences:com\.apple\./)
    const opened: string[] = []
    const setup = textsSetupOf(
      ctxOf(
        () => null,
        undefined,
        (u) => (opened.push(u), Promise.resolve()),
      ),
      fakeTexts(),
      PART,
    )
    for (const pane of SETUP_PANES) await setup.openSettings(pane)
    expect(opened).toEqual(SETUP_PANES.map((p) => PANE_URLS[p]))
  })

  it('the drag tile is the running Grover.app itself, never the part inside it', () => {
    expect(APP_PATH).toBe('/Applications/Grover.app')
  })

  it('startDrag drags the main app; no part answers unavailable; a failed drag answers failed', async () => {
    const dragged: string[] = []
    const ctx = ctxOf(
      () => null,
      (f) => (dragged.push(f), Promise.resolve(true)),
    )
    expect(await textsSetupOf(ctx, fakeTexts(), PART).startDrag('messages')).toEqual({ ok: true })
    expect(dragged).toEqual([APP_PATH])
    const none = textsSetupOf(ctx, fakeTexts(), { ...PART, partExists: () => false })
    expect(await none.startDrag('messages')).toEqual({ ok: false, why: 'unavailable' })
    expect(dragged).toEqual([APP_PATH])
    const stuck = textsSetupOf(
      ctxOf(
        () => null,
        () => Promise.resolve(false),
      ),
      fakeTexts(),
      PART,
    )
    expect(await stuck.startDrag('messages')).toEqual({ ok: false, why: 'failed' })
  })

  it('status comes from the part (read now while on), states and permissions only', async () => {
    let refreshed = 0
    const on = messagesControlOf(
      fakeTexts({ refresh: () => (refreshed++, Promise.resolve(status({ paused: true }))) }),
      () => true,
    )
    expect(await on.status()).toEqual({
      enabled: true,
      running: true,
      paused: true,
      fullDiskAccess: 'granted',
      automation: 'unknown',
      background: 'unknown',
      extraGrant: false,
      failed: false,
    })
    expect(refreshed).toBe(1)
    const off = messagesControlOf(fakeTexts({ isOn: () => false, status: () => null }), () => true)
    expect(await off.status()).toMatchObject({ enabled: false, running: false })
  })

  it('texts on but not running say why: no answer, or a listener it won’t trust', async () => {
    const problem = async (over: Partial<Texts>) =>
      (await messagesControlOf(fakeTexts(over), () => true).status()).problem
    const silent = { refresh: () => Promise.resolve(null), status: () => null }
    expect(await problem(silent)).toBe('helper_not_answering')
    expect(await problem({ ...silent, untrusted: () => true })).toBe('helper_untrusted')
    // an unpaired part is off, so there is nothing stuck to explain.
    const unpaired = { refresh: () => Promise.resolve(status({ state: 'unpaired' })) }
    expect(await problem(unpaired)).toBeUndefined()
    expect(await problem({})).toBeUndefined()
    expect(await problem({ ...silent, isOn: () => false })).toBeUndefined()
  })

  it('enable answers in setup words; a build without the part never registers it', async () => {
    let enabled = 0
    const answer = (r: Awaited<ReturnType<Texts['enable']>>) =>
      messagesControlOf(fakeTexts({ enable: () => (enabled++, Promise.resolve(r)) }), () => true)
    expect(await answer({ ok: true }).enable()).toBe('ok')
    expect(await answer({ ok: false, why: 'not_signed_in' }).enable()).toBe('not_paired')
    expect(await answer({ ok: false, why: 'pair_declined' }).enable()).toBe('declined')
    expect(await answer({ ok: false, why: 'pair_refused' }).enable()).toBe('refused')
    expect(await answer({ ok: false, why: 'network' }).enable()).toBe('failed')
    // a part that never started is its own answer: trying again can't help.
    expect(await answer({ ok: false, why: 'part_never_started' }).enable()).toBe('part_not_started')
    // A part that dropped out mid-pairing may start next time: the generic words stay.
    expect(await answer({ ok: false, why: 'part_not_running' }).enable()).toBe('failed')
    expect(enabled).toBe(7)
    const none = messagesControlOf(
      fakeTexts({ enable: () => (enabled++, Promise.resolve({ ok: true })) }),
      () => false,
    )
    expect(await none.enable()).toBe('unavailable')
    expect(enabled).toBe(7)
  })

  it('a disable the part never confirms is an error, never "off"', async () => {
    const stuck = messagesControlOf(
      fakeTexts({ disable: () => Promise.resolve({ ok: false, why: 'part_not_running' }) }),
      () => true,
    )
    await expect(stuck.disable()).rejects.toThrow(/part_not_running/)
  })

  it('a part that answers unpaired or ended runs no texts: setup says off, so they can be turned on again', async () => {
    for (const state of ['unpaired', 'ended'] as const) {
      const c = messagesControlOf(
        fakeTexts({ refresh: () => Promise.resolve(status({ state })) }),
        () => true,
      )
      expect(await c.status()).toMatchObject({ enabled: false, running: false })
      expect(textsStatusOf(await c.status()).state).toBe('off')
    }
  })

  it('checkAutomation asks the part only while it runs and Automation is not granted', async () => {
    let asked = 0
    const texts = (automation: 'granted' | 'unknown') =>
      fakeTexts({
        refresh: () =>
          Promise.resolve(
            status({
              permissions: { full_disk_access: 'granted', automation_messages: automation },
            }),
          ),
        checkAutomation: () => (asked++, Promise.resolve()),
      })
    await textsSetupOf(
      ctxOf(() => null),
      texts('unknown'),
      PART,
    ).checkAutomation()
    await textsSetupOf(
      ctxOf(() => null),
      texts('granted'),
      PART,
    ).checkAutomation()
    expect(asked).toBe(1)
  })
})
