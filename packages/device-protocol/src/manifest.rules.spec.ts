import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { CAPABILITIES, CAPABILITY_IDS } from './capabilities'
import {
  MANIFEST_VERSION,
  capabilityStateSchema,
  manifestSchema,
  readManifest,
  toolIsListed,
  type Manifest,
} from './manifest'

const FIXTURES = join(__dirname, '..', 'fixtures')
const read = (p: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as Record<string, unknown>
const DESKTOP = { vendor: 'grover-desktop', hosts: ['imessage'] }

const mac = (): Manifest =>
  manifestSchema.parse(read('1.0/up/grover-desktop/hello-macos.json')['manifest'])

describe('the manifest', () => {
  it('v, platform, osVersion, appVersion and capabilities; each capability version, on, paused, permissions, via', () => {
    const m = mac()
    expect(Object.keys(m)).toEqual(['v', 'platform', 'osVersion', 'appVersion', 'capabilities'])
    expect(m.v).toBe(MANIFEST_VERSION)
    expect(Object.keys(capabilityStateSchema.shape).sort()).toEqual(
      ['on', 'paused', 'permissions', 'version', 'via'].sort(),
    )
    expect(m.capabilities['texts.read']).toEqual({
      version: 1,
      on: true,
      paused: false,
      permissions: { full_disk_access: 'granted' },
      via: 'imessage',
    })
  })

  it('every manifest fixture of every kept minor is a manifest a device may send', () => {
    for (const minor of readdirSync(FIXTURES).filter((d) => /^\d+\.\d+$/.test(d)))
      for (const vendor of readdirSync(join(FIXTURES, minor, 'up')))
        for (const f of readdirSync(join(FIXTURES, minor, 'up', vendor))) {
          const frame = read(join(minor, 'up', vendor, f))
          if ('manifest' in frame)
            expect(manifestSchema.safeParse(frame['manifest']).error).toBeUndefined()
        }
  })

  it('a key only when this platform supports it: texts on Windows is not a manifest a device may send', () => {
    const win = manifestSchema.parse(read('1.0/up/grover-desktop/hello-windows.json')['manifest'])
    expect(Object.keys(win.capabilities)).toEqual(['browser.tabs'])
    const claim = {
      ...win,
      capabilities: { ...win.capabilities, 'texts.read': mac().capabilities['texts.read'] },
    }
    expect(manifestSchema.safeParse(claim).success).toBe(false)
  })

  it('there is no "unsupported" value: a capability is present or absent', () => {
    const state = { version: 1, on: true, paused: false, permissions: {} }
    expect(capabilityStateSchema.safeParse({ ...state, supported: false }).success).toBe(false)
    expect(capabilityStateSchema.safeParse({ ...state, on: 'unsupported' }).success).toBe(false)
  })

  it('permissions are the catalog’s for that capability, each granted, missing or unknown', () => {
    const m = mac()
    const withExtra = {
      ...m,
      capabilities: {
        ...m.capabilities,
        'texts.read': {
          ...m.capabilities['texts.read'],
          permissions: { automation_messages: 'granted' },
        },
      },
    }
    expect(manifestSchema.safeParse(withExtra).success).toBe(false)
    const denied = {
      ...m,
      capabilities: {
        ...m.capabilities,
        'texts.read': {
          ...m.capabilities['texts.read'],
          permissions: { full_disk_access: 'denied' },
        },
      },
    }
    expect(manifestSchema.safeParse(denied).success).toBe(false)
  })

  it('no content, name, handle or token: an extra field is refused when sent and stripped when received', () => {
    const m = mac()
    for (const extra of [{ token: 'grv_dt_x' }, { deviceName: 'Ana’s Mac' }, { lastText: 'hi' }]) {
      expect(manifestSchema.safeParse({ ...m, ...extra }).success).toBe(false)
      const r = readManifest({ ...m, ...extra }, DESKTOP)
      expect(r.ok && JSON.stringify(r.manifest)).not.toContain(Object.values(extra)[0])
    }
    expect(
      manifestSchema.safeParse({ ...m, osVersion: 'Ana Lopez <ana@example.com>' }).success,
    ).toBe(false)
    expect(manifestSchema.safeParse({ ...m, appVersion: 'latest' }).success).toBe(false)
  })

  it('unknown permission states count as not granted: a received one reads `unknown`', () => {
    const m = read('1.0/up/grover-desktop/hello-macos.json')['manifest'] as Manifest
    const odd = {
      ...m,
      capabilities: {
        ...m.capabilities,
        'texts.read': {
          ...m.capabilities['texts.read'],
          permissions: { full_disk_access: 'limited' },
        },
        'texts.watch': { ...m.capabilities['texts.watch'], permissions: {} },
      },
    }
    const r = readManifest(odd, DESKTOP)
    expect(r.ok && r.manifest.capabilities['texts.read']?.permissions).toEqual({
      full_disk_access: 'unknown',
    })
    expect(r.ok && r.manifest.capabilities['texts.watch']?.permissions).toEqual({
      full_disk_access: 'unknown',
    })
  })

  it('a received manifest that is not one (no platform, an unknown platform, too many keys) is unreadable', () => {
    const m = mac()
    expect(readManifest({ ...m, platform: undefined } as never, DESKTOP).ok).toBe(false)
    expect(readManifest({ ...m, platform: 'plan9' }, DESKTOP).ok).toBe(false)
    const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`x.y${i}`, {}]))
    expect(readManifest({ ...m, capabilities: many }, DESKTOP).ok).toBe(false)
  })

  it('toolIsListed names only tools of capabilities the manifest lists', () => {
    const win = manifestSchema.parse(read('1.0/up/grover-desktop/hello-windows.json')['manifest'])
    expect(toolIsListed(win, 'tab_open')).toBe(true)
    expect(toolIsListed(win, 'list_conversations')).toBe(false)
    expect(toolIsListed(win, 'no_such_tool')).toBe(false)
    expect(
      CAPABILITY_IDS.every((id) => CAPABILITIES[id].tools.every((t) => toolIsListed(mac(), t))),
    ).toBe(true)
  })
})
