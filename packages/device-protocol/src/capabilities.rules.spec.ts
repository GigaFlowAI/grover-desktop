import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  CAPABILITIES,
  CAPABILITY_IDS,
  DESKTOP_VENDOR,
  TEXTS_VENDOR,
  capabilitiesRunBy,
  capabilityOfFrame,
  capabilityOfMethod,
  capabilityOfTool,
  catalogVersions,
  commonCapabilities,
  isCapabilityId,
} from './capabilities'
import { PERMISSIONS, PLATFORMS, VENDOR_KEY } from './os'
import { FRAMES_REQUEST_METHOD, TAB_TOOL_NAMES } from './tools/tabs'
import { IMESSAGE_READ_TOOLS, IMESSAGE_SEND_METHOD } from './tools/texts'

const FIXTURES = join(__dirname, '..', 'fixtures')
const kept = readdirSync(FIXTURES).filter((d) => /^\d+\.\d+$/.test(d))

describe('the capability catalog', () => {
  it('the seven ids, area.verb, unique, each with its version, platforms, permissions, tools, methods, frames and vendor', () => {
    expect(CAPABILITY_IDS).toEqual([
      'browser.tabs',
      'texts.read',
      'texts.send',
      'texts.watch',
      'browser.view',
      'folder.read',
      'canvas.inputs',
    ])
    expect(new Set(CAPABILITY_IDS).size).toBe(CAPABILITY_IDS.length)
    expect(Object.keys(CAPABILITIES).sort()).toEqual([...CAPABILITY_IDS].sort())
    for (const id of CAPABILITY_IDS) {
      expect(id).toMatch(/^[a-z]+\.[a-z]+$/)
      const e = CAPABILITIES[id]
      expect(Number.isInteger(e.version) && e.version >= 1).toBe(true)
      expect(e.platforms.length).toBeGreaterThan(0)
      expect(e.platforms.every((p) => (PLATFORMS as readonly string[]).includes(p))).toBe(true)
      expect(e.permissions.every((p) => (PERMISSIONS as readonly string[]).includes(p))).toBe(true)
      expect(e.vendor).toMatch(VENDOR_KEY)
      expect(e.tools.length + e.methods.length + e.frames.length).toBeGreaterThan(0)
    }
  })

  it('tabs run on every platform in the desktop; texts run on macOS in the texts device', () => {
    expect(CAPABILITIES['browser.tabs']).toMatchObject({
      platforms: ['macos', 'windows', 'linux'],
      permissions: [],
      vendor: DESKTOP_VENDOR,
    })
    for (const id of ['texts.read', 'texts.send', 'texts.watch'] as const)
      expect(CAPABILITIES[id]).toMatchObject({ platforms: ['macos'], vendor: TEXTS_VENDOR })
    expect(CAPABILITIES['texts.read'].permissions).toEqual(['full_disk_access'])
    expect(CAPABILITIES['texts.send'].permissions).toEqual(['automation_messages'])
    expect(capabilitiesRunBy(DESKTOP_VENDOR)).toEqual([
      'browser.tabs',
      'browser.view',
      'folder.read',
      'canvas.inputs',
    ])
    // the view host's methods are held: no tool of it can be allow-listed.
    expect(CAPABILITIES['browser.view']).toMatchObject({
      platforms: ['macos', 'windows', 'linux'],
      permissions: [],
      tools: [],
      vendor: DESKTOP_VENDOR,
    })
    expect(capabilitiesRunBy(TEXTS_VENDOR)).toEqual(['texts.read', 'texts.send', 'texts.watch'])
    expect(capabilitiesRunBy('nobody')).toEqual([])
  })

  it('one owner per tool, method and frame', () => {
    for (const kind of ['tools', 'methods', 'frames'] as const) {
      const all = CAPABILITY_IDS.flatMap((id) => CAPABILITIES[id][kind])
      expect(new Set(all).size).toBe(all.length)
    }
    for (const t of TAB_TOOL_NAMES) expect(capabilityOfTool(t)).toBe('browser.tabs')
    expect(capabilityOfTool('list_conversations')).toBe('texts.read')
    expect(capabilityOfTool('changes_since')).toBe('texts.watch')
    expect(capabilityOfMethod(IMESSAGE_SEND_METHOD)).toBe('texts.send')
    // the frames ask goes only to a device whose tabs are ready.
    expect(capabilityOfMethod(FRAMES_REQUEST_METHOD)).toBe('browser.tabs')
    expect(capabilityOfFrame('changed')).toBe('texts.watch')
    expect(capabilityOfTool('evaluate')).toBeNull()
    expect(capabilityOfFrame('hello')).toBeNull()
  })

  it('every texts read tool is owned, and the held send is a method, never a tool', () => {
    for (const t of Object.keys(IMESSAGE_READ_TOOLS)) expect(capabilityOfTool(t)).not.toBeNull()
    expect(CAPABILITY_IDS.flatMap((id) => CAPABILITIES[id].tools)).not.toContain(
      IMESSAGE_SEND_METHOD,
    )
    expect(CAPABILITY_IDS.flatMap((id) => CAPABILITIES[id].tools)).not.toContain('send_message')
  })

  it.each(kept)(
    'ids are never removed and versions only rise against fixtures/%s/catalog.json',
    (minor) => {
      const before = JSON.parse(
        readFileSync(join(FIXTURES, minor, 'catalog.json'), 'utf8'),
      ) as Record<string, number>
      for (const [id, version] of Object.entries(before)) {
        expect(isCapabilityId(id)).toBe(true)
        if (isCapabilityId(id)) expect(CAPABILITIES[id].version).toBeGreaterThanOrEqual(version)
      }
    },
  )

  it('the newest kept catalog fixture is this catalog (a new id or version needs a new minor’s fixture)', () => {
    const newest = [...kept]
      .sort((a, b) => Number(a.split('.')[1]) - Number(b.split('.')[1]))
      .at(-1)
    const snapshot = JSON.parse(
      readFileSync(join(FIXTURES, newest ?? '', 'catalog.json'), 'utf8'),
    ) as object
    expect(catalogVersions()).toEqual(snapshot)
  })

  it('commonCapabilities keeps the ids both know, at the lower version, and drops unknown ids', () => {
    expect(
      commonCapabilities(
        { 'browser.tabs': 1, 'texts.watch': 2, 'screen.capture': 1 },
        { 'browser.tabs': 3, 'texts.watch': 1, 'screen.capture': 1, 'texts.read': 1 },
      ),
    ).toEqual({ 'browser.tabs': 1, 'texts.watch': 1 })
  })
})
