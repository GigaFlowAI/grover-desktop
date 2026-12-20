import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SETUP_PANES } from '@grover/device-protocol'
import { PANE_URLS } from '../capabilities/macos/panes'
import { listDisplays, screenStatus } from './screen-share'
import { SCREEN_FILE, fileScreenStore } from './screen-store'
import { BUILT_IN, DELL, screenUnderTest } from './testing'

// `status` is the
// preflight's yes, else the desktop's own `screenAsked` mark tells denied from not asked; `displays`
// lists the displays with no prompt; the Screen Recording pane is a fixed setup@1 pane.

let dir: string | null = null
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

describe('status', () => {
  it.each([
    ['granted', false, 'granted'],
    ['granted', true, 'granted'],
    ['not-determined', false, 'not-asked'],
    ['denied', false, 'not-asked'],
    ['denied', true, 'denied'],
    ['not-determined', true, 'denied'],
    ['restricted', true, 'denied'],
    ['unknown', false, 'not-asked'],
  ] as const)('the preflight %s with the mark %s is %s', (preflight, asked, want) => {
    expect(screenStatus(preflight, asked)).toBe(want)
  })

  it('status answers through the share, and asks macOS nothing (no capture lookup)', async () => {
    const t = screenUnderTest({ preflight: 'denied', asked: true })
    expect(await t.share.status()).toBe('denied')
    t.setPreflight('granted')
    expect(await t.share.status()).toBe('granted')
    expect(t.lookups()).toBe(0)
  })
})

describe('the screenAsked mark is the desktop’s own', () => {
  it('no file reads as not asked; the mark is written once, 600, and read back', () => {
    dir = mkdtempSync(join(tmpdir(), 'screen-'))
    const file = join(dir, SCREEN_FILE)
    expect(fileScreenStore(file).read()).toBe(false)
    fileScreenStore(file).mark()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ v: 1, asked: true })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(fileScreenStore(file).read()).toBe(true)
  })

  it('a file in another shape reads as not asked', () => {
    dir = mkdtempSync(join(tmpdir(), 'screen-'))
    const file = join(dir, SCREEN_FILE)
    writeFileSync(file, JSON.stringify({ v: 1, asked: true, on: true }))
    expect(fileScreenStore(file).read()).toBe(false)
    writeFileSync(file, 'not json')
    expect(fileScreenStore(file).read()).toBe(false)
  })
})

describe('displays', () => {
  it('id, macOS’s name, the menu-bar display and the size; nothing else', () => {
    expect(listDisplays([BUILT_IN, DELL], BUILT_IN.id)).toEqual([
      { id: '1', name: 'Built-in Retina Display', primary: true, width: 1512, height: 982 },
      { id: '69733378', name: 'DELL U2720Q', primary: false, width: 2560, height: 1440 },
    ])
  })

  it('at most 8', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ ...DELL, id: i + 1 }))
    expect(listDisplays(many, 1)).toHaveLength(8)
  })

  it('listing displays shows no prompt: no capture source is looked up', async () => {
    const t = screenUnderTest()
    expect(await t.share.displays()).toHaveLength(2)
    expect(t.lookups()).toBe(0)
  })
})

describe('the Screen Recording pane', () => {
  it('setup@1’s pane list gains screen_recording, at Privacy_ScreenCapture', () => {
    expect(SETUP_PANES).toContain('screen_recording')
    expect(PANE_URLS.screen_recording).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    )
  })
})
