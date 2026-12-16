import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  deviceFrameSchema,
  helloFrameSchema,
  manifestFrameSchema,
  quittingFrameSchema,
  readDeviceFrame,
  serverFrameSchema,
} from './frames'
import * as protocol from './index'

const FIXTURES = join(__dirname, '..', 'fixtures')
const read = (p: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as Record<string, unknown>
const list = (dir: string): string[] => readdirSync(join(FIXTURES, dir)).map((f) => join(dir, f))
const DESKTOP = { vendor: 'grover-desktop' }
const up = (minor: string): string[] =>
  readdirSync(join(FIXTURES, minor, 'up')).flatMap((v) => list(join(minor, 'up', v)))

describe('hello and updates, one mechanism', () => {
  it('hello is { type, protocol, manifest, tools }: no platform, helperVersion, osVersion, permissions or paused', () => {
    expect(Object.keys(helloFrameSchema.shape).sort()).toEqual(
      ['manifest', 'protocol', 'tools', 'type'].sort(),
    )
    const hello = read('1.0/up/grover-desktop/hello-macos.json')
    for (const old of [
      { platform: 'macos' },
      { helperVersion: '1.4.0' },
      { osVersion: '15.2' },
      { permissions: {} },
      { paused: false },
    ])
      expect(helloFrameSchema.safeParse({ ...hello, ...old }).success).toBe(false)
  })

  it('the manifest frame carries the whole manifest and replaces the paused frame', () => {
    expect(Object.keys(manifestFrameSchema.shape).sort()).toEqual(['manifest', 'type'])
    expect(
      manifestFrameSchema.parse(read('1.0/up/imessage/manifest.json')).manifest.capabilities[
        'texts.read'
      ]?.paused,
    ).toBe(true)
    expect(deviceFrameSchema.safeParse({ type: 'paused', paused: true }).success).toBe(false)
    expect(deviceFrameSchema.options.map((o) => o.shape.type.value).sort()).toEqual(
      ['changed', 'hello', 'manifest', 'quitting', 'rpc'].sort(),
    )
  })

  it.each([...up('1.0'), ...up('1.1'), ...up('1.2'), ...up('1.3')])(
    '%s is a frame a device sends (strict)',
    (f) => {
      expect(deviceFrameSchema.safeParse(read(f)).error).toBeUndefined()
    },
  )

  it.each([...list('1.0/down'), ...list('1.1/down'), ...list('1.2/down'), ...list('1.3/down')])(
    '%s is a frame a server sends (strict)',
    (f) => {
      expect(serverFrameSchema.safeParse(read(f)).error).toBeUndefined()
    },
  )

  it('quitting is a frame of its own, with nothing in it, read as itself', () => {
    expect(quittingFrameSchema.safeParse({ type: 'quitting', why: 'x' }).success).toBe(false)
    expect(readDeviceFrame(read('1.1/up/grover-desktop/quitting.json') as never, DESKTOP)).toEqual({
      ok: true,
      frame: { type: 'quitting' },
      ignored: [],
    })
    // Tolerant receive: a newer app's extra field is stripped, never a reason to drop the frame.
    expect(readDeviceFrame({ type: 'quitting', at: 1 }, DESKTOP)).toMatchObject({
      ok: true,
      frame: { type: 'quitting' },
    })
  })

  it('a manifest frame reads as the new state of the device, pause included', () => {
    const r = readDeviceFrame(read('1.0/up/imessage/manifest.json') as never, {
      vendor: 'imessage',
    })
    expect(r.ok && r.frame.type).toBe('manifest')
    if (r.ok && r.frame.type === 'manifest')
      expect(Object.values(r.frame.manifest.capabilities).every((c) => c?.paused)).toBe(true)
  })
})

describe('the pre-protocol frames are gone; the manifest is the only gate', () => {
  // What the Swift helper and the desktop's first dev builds sent before protocol 1.0.
  const oldHello = {
    type: 'hello',
    helperVersion: '0.1.0',
    osVersion: '14.5',
    permissions: { full_disk_access: 'granted', automation_messages: 'unknown' },
    paused: false,
    tools: [],
  }

  it('a pre-protocol hello is unreadable, whoever sends it: it never becomes a manifest', () => {
    for (const sender of [{ vendor: 'imessage' }, DESKTOP])
      for (const hello of [oldHello, { ...oldHello, platform: 'macos', vendor: 'grover-desktop' }])
        expect(readDeviceFrame(hello, sender)).toEqual({ ok: false, why: 'unreadable' })
  })

  it('the old Pause frame is a type this build doesn’t know: ignored, never a pause', () => {
    expect(readDeviceFrame({ type: 'paused', paused: true }, { vendor: 'imessage' })).toEqual({
      ok: false,
      why: 'unknown_type',
      type: 'paused',
    })
  })

  it('the package exports no pre-protocol name', () => {
    expect(Object.keys(protocol).filter((k) => /legacy/i.test(k))).toEqual([])
  })
})
