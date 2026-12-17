import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { commonCapabilities } from './capabilities'
import {
  deviceFrameSchema,
  methodNotFound,
  readDeviceFrame,
  readServerFrame,
  rpcMessageKind,
  serverFrameSchema,
  type DeviceFrameRead,
} from './frames'
import type { JsonValue } from './json'
import { toolIsListed } from './manifest'

const FIXTURES = join(__dirname, '..', 'fixtures')
const read = (p: string): JsonValue =>
  JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as JsonValue
const DESKTOP = { vendor: 'grover-desktop', hosts: ['imessage'] }
const TEXTS = { vendor: 'imessage' }

const kept = (r: DeviceFrameRead) => {
  if (!r.ok || (r.frame.type !== 'hello' && r.frame.type !== 'manifest'))
    throw new Error('not a manifest')
  return { capabilities: r.frame.manifest.capabilities, ignored: r.ignored }
}

describe('unknown is ignored safely', () => {
  it('every future fixture is refused by the strict send parsers (they are newer than this build)', () => {
    for (const f of readdirSync(join(FIXTURES, 'future/down')))
      expect(serverFrameSchema.safeParse(read(join('future/down', f))).success).toBe(false)
    for (const v of readdirSync(join(FIXTURES, 'future/up')))
      for (const f of readdirSync(join(FIXTURES, 'future/up', v)))
        if (!f.startsWith('manifest-'))
          expect(deviceFrameSchema.safeParse(read(join('future/up', v, f))).success).toBe(false)
  })

  it('the server strips unknown fields: a newer hello reads with its manifest, its extras gone', () => {
    const r = readDeviceFrame(read('future/up/grover-desktop/hello-newer.json'), DESKTOP)
    expect(r).toMatchObject({ ok: true, frame: { type: 'hello', protocol: '1.5' } })
    expect(JSON.stringify(r)).not.toMatch(/theme|arch|profiles|notifications|screen_recording/)
    const rpc = readDeviceFrame(read('future/up/imessage/rpc-answer-extra.json'), TEXTS)
    expect(rpc.ok && rpc.frame).toEqual(read('1.0/up/imessage/rpc-answer.json'))
  })

  it('the app strips unknown fields too: a newer welcome and an rpc frame with extras read', () => {
    const w = readServerFrame(read('future/down/welcome-newer.json'))
    expect(w.ok && Object.keys(w.frame).sort()).toEqual([
      'capabilities',
      'features',
      'protocol',
      'type',
    ])
    const rpc = readServerFrame(read('future/down/rpc-notification-unknown.json'))
    expect(rpc.ok && Object.keys(rpc.frame).sort()).toEqual(['callId', 'message', 'type'])
  })

  it('a frame type this build doesn’t know is ignored, on both sides, never a close', () => {
    expect(readServerFrame(read('future/down/unknown-frame.json'))).toEqual({
      ok: false,
      why: 'unknown_type',
      type: 'pause_all',
    })
    expect(readDeviceFrame(read('future/up/grover-desktop/unknown-frame.json'), DESKTOP)).toEqual({
      ok: false,
      why: 'unknown_type',
      type: 'screen',
    })
  })

  it('an unknown notification is a notification (ignored); an unknown request is answered method_not_found', () => {
    const r = readServerFrame(read('future/down/rpc-notification-unknown.json'))
    expect(r.ok && r.frame.type === 'rpc' && rpcMessageKind(r.frame.message as JsonValue)).toBe(
      'notification',
    )
    expect(rpcMessageKind({ jsonrpc: '2.0', id: 3, method: 'grover/screen' })).toBe('request')
    expect(rpcMessageKind({ jsonrpc: '2.0', id: 3, result: {} })).toBe('answer')
    expect(rpcMessageKind({ jsonrpc: '1.0', id: 3, method: 'x' })).toBe('unreadable')
    expect(methodNotFound(3)).toEqual({
      jsonrpc: '2.0',
      id: 3,
      error: { code: -32601, message: 'Method not found' },
    })
  })

  it('what isn’t a frame is unreadable, not a crash', () => {
    for (const bad of [null, 3, 'hello', [], {}, { type: 7 }] as JsonValue[]) {
      expect(readDeviceFrame(bad, DESKTOP)).toEqual({ ok: false, why: 'unreadable' })
      expect(readServerFrame(bad)).toEqual({ ok: false, why: 'unreadable' })
    }
    expect(
      readDeviceFrame({ type: 'hello', protocol: '2.0', manifest: {}, tools: [] }, DESKTOP),
    ).toEqual({
      ok: false,
      why: 'unsupported_protocol',
      protocol: '2.0',
    })
  })

  it('a pathologically nested frame is unreadable on both sides, never a throw', () => {
    let deep: JsonValue = []
    for (let i = 0; i < 200_000; i++) deep = [deep]
    const frame = {
      type: 'rpc',
      callId: '0b6f6a54-2f4d-4f0e-8d54-6a1d7a6a3f10',
      message: { jsonrpc: '2.0', id: 1, result: deep },
    }
    expect(() => readServerFrame(frame)).not.toThrow()
    expect(() =>
      readDeviceFrame({ type: 'manifest', manifest: { v: 1, capabilities: { x: deep } } }, DESKTOP),
    ).not.toThrow()
  })
})

describe('unknown capabilities are ignored, both ways', () => {
  it('a newer app lists screen.capture: dropped and named, the rest of the manifest used', () => {
    const { capabilities, ignored } = kept(
      readDeviceFrame(read('future/up/grover-desktop/hello-newer.json'), DESKTOP),
    )
    expect(ignored).toEqual([{ id: 'screen.capture', why: 'unknown_id' }])
    expect(Object.keys(capabilities).sort()).toEqual(['browser.tabs', 'texts.watch'])
    expect(capabilities['texts.watch']).toEqual({
      version: 1,
      on: true,
      paused: false,
      permissions: { full_disk_access: 'granted' },
      via: 'imessage',
    })
  })

  it('a Linux manifest listing texts.read: ignored (the catalog doesn’t list Linux)', () => {
    const { capabilities, ignored } = kept(
      readDeviceFrame(read('future/up/grover-desktop/manifest-linux-texts.json'), DESKTOP),
    )
    expect(ignored).toEqual([{ id: 'texts.read', why: 'off_platform' }])
    expect(Object.keys(capabilities)).toEqual(['browser.tabs'])
  })

  it('a host claiming texts.read without via is ignored: only the texts device runs it', () => {
    const { capabilities, ignored } = kept(
      readDeviceFrame(read('future/up/grover-desktop/manifest-texts-without-via.json'), DESKTOP),
    )
    expect(ignored).toEqual([{ id: 'texts.read', why: 'not_sender' }])
    expect(Object.keys(capabilities)).toEqual(['browser.tabs'])
  })

  it('the child claiming browser.tabs is ignored; its own texts.read is kept', () => {
    const { capabilities, ignored } = kept(
      readDeviceFrame(read('future/up/imessage/manifest-claims-tabs.json'), TEXTS),
    )
    expect(ignored).toEqual([{ id: 'browser.tabs', why: 'not_sender' }])
    expect(Object.keys(capabilities)).toEqual(['texts.read'])
  })

  it('via is accepted only from a host of that vendor', () => {
    const hello = read('1.0/up/grover-desktop/hello-macos.json')
    const notAHost = kept(readDeviceFrame(hello, { vendor: 'grover-desktop' }))
    expect(Object.keys(notAHost.capabilities)).toEqual(['browser.tabs'])
    expect(notAHost.ignored.map((i) => i.why)).toEqual(['not_sender', 'not_sender', 'not_sender'])
    const viaWrongVendor = kept(
      readDeviceFrame(hello, { vendor: 'grover-desktop', hosts: ['other'] }),
    )
    expect(Object.keys(viaWrongVendor.capabilities)).toEqual(['browser.tabs'])
    expect(Object.keys(kept(readDeviceFrame(hello, DESKTOP)).capabilities)).toHaveLength(4)
  })

  it('one bad key (an overlong id, a version out of range) drops only itself, both ways', () => {
    const hello = read('1.0/up/grover-desktop/hello-macos.json') as {
      manifest: { capabilities: object }
    }
    const long = 'x.'.padEnd(500, 'y')
    const m = {
      ...hello.manifest,
      capabilities: {
        ...hello.manifest.capabilities,
        [long]: { version: 1, on: true, paused: false, permissions: {} },
        'texts.watch': {
          version: 99_999,
          on: true,
          paused: false,
          permissions: {},
          via: 'imessage',
        },
      },
    }
    const r = kept(readDeviceFrame({ type: 'manifest', manifest: m }, DESKTOP))
    expect(Object.keys(r.capabilities).sort()).toEqual(['browser.tabs', 'texts.read', 'texts.send'])
    expect(r.ignored).toEqual([
      { id: 'texts.watch', why: 'unreadable' },
      { id: long.slice(0, 80), why: 'unknown_id' },
    ])
    const w = readServerFrame({
      ...(read('1.0/down/welcome.json') as object),
      capabilities: { 'browser.tabs': 1, 'texts.read': 0, [long]: 1 },
    })
    expect(w.ok && w.frame.type === 'welcome' && w.frame.capabilities).toEqual({
      'browser.tabs': 1,
    })
    expect(w.ok && w.ignored).toEqual(['texts.read', long.slice(0, 80)])
  })

  it('the app drops capability ids it doesn’t know from welcome, and keeps the rest', () => {
    const w = readServerFrame(read('future/down/welcome-newer.json'))
    expect(w.ok && w.ignored).toEqual(['screen.capture'])
    expect(w.ok && w.frame.type === 'welcome' && w.frame.capabilities).toEqual({
      'browser.tabs': 2,
      'texts.read': 1,
      'texts.send': 1,
      'texts.watch': 2,
    })
  })

  it('the app lists texts.watch version 1, the server serves version 2: served at version 1', () => {
    const w = readServerFrame(read('future/down/welcome-newer.json'))
    const served = w.ok && w.frame.type === 'welcome' ? w.frame.capabilities : {}
    expect(commonCapabilities({ 'texts.watch': 1, 'browser.tabs': 1 }, served)).toEqual({
      'texts.watch': 1,
      'browser.tabs': 1,
    })
  })

  it('a device asked for a tool of a capability it doesn’t list answers method_not_found', () => {
    const { capabilities } = kept(
      readDeviceFrame(read('1.0/up/grover-desktop/hello-windows.json'), DESKTOP),
    )
    expect(toolIsListed({ capabilities }, 'list_conversations')).toBe(false)
    expect(toolIsListed({ capabilities }, 'tab_open')).toBe(true)
  })
})
