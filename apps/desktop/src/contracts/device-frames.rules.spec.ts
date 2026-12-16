import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { TAB_TOOL_NAMES, type JsonValue } from '@grover/device-protocol'
import {
  TAB_TOOL_NAMES as DESKTOP_TAB_TOOLS,
  deviceFrameSchema,
  helloFrameSchema,
  readServerFrame,
  rpcFrameSchema,
} from './device'

// the desktop's frames are the
// device protocol's. Its fixtures are read as files: the hello and manifest a 1.0 desktop sends,
// and what a 1.0 server sends down. The pre-protocol hello is gone.
const FIXTURES = join(__dirname, '..', '..', '..', '..', 'packages', 'device-protocol', 'fixtures')
const read = (p: string): JsonValue =>
  JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as JsonValue
const obj = (p: string): Record<string, JsonValue> => read(p) as Record<string, JsonValue>

describe('the protocol package’s fixture frames parse', () => {
  it('the fixture folders are where the desktop expects them (a move shows up here)', () => {
    expect(
      readdirSync(join(FIXTURES, '1.0', 'up', 'grover-desktop')).length,
    ).toBeGreaterThanOrEqual(2)
    expect(readdirSync(join(FIXTURES, '1.0', 'down')).length).toBeGreaterThanOrEqual(2)
  })

  it('the 1.0 desktop hello and manifest fixtures are frames the desktop may send', () => {
    for (const f of readdirSync(join(FIXTURES, '1.0', 'up', 'grover-desktop')))
      expect([
        f,
        deviceFrameSchema.safeParse(read(join('1.0', 'up', 'grover-desktop', f))).success,
      ]).toEqual([f, true])
  })

  it('the pre-protocol desktop hello is not a hello the desktop sends any more', () => {
    const old = {
      type: 'hello',
      vendor: 'grover-desktop',
      platform: 'linux',
      helperVersion: '0.1.0',
      osVersion: '6.8.0-45-generic',
      permissions: {},
      paused: false,
      tools: [],
    }
    expect(helloFrameSchema.safeParse(old).success).toBe(false)
  })

  it.each(readdirSync(join(FIXTURES, '1.0', 'down')))(
    '%s, sent down by a 1.0 server, is read by the desktop',
    (f) => {
      expect(readServerFrame(read(join('1.0', 'down', f)))).toMatchObject({ ok: true })
    },
  )

  it('the request fixture is an rpc frame with a message and no failure', () => {
    const f = rpcFrameSchema.parse(read('1.0/down/rpc-request.json'))
    expect(f.message).toBeDefined()
    expect(f.failure).toBeUndefined()
  })

  it('the hello and the rpc frame are strict', () => {
    const hello = obj('1.0/up/grover-desktop/hello-macos.json')
    expect(helloFrameSchema.safeParse({ ...hello, extra: 1 }).success).toBe(false)
    expect(helloFrameSchema.safeParse({ ...hello, vendor: 'grover-desktop' }).success).toBe(false)
    expect(
      rpcFrameSchema.safeParse({ type: 'rpc', callId: 'not-a-uuid', message: { jsonrpc: '2.0' } })
        .success,
    ).toBe(false)
    expect(
      rpcFrameSchema.safeParse({
        type: 'rpc',
        callId: '0b6f6a54-2f4d-4f0e-8d54-6a1d7a6a3f10',
        failure: { code: 'boom' },
      }).success,
    ).toBe(false)
  })

  it('the desktop’s tab tools are the browser.tabs tools of the protocol’s catalog', () => {
    expect([...DESKTOP_TAB_TOOLS]).toEqual([...TAB_TOOL_NAMES])
  })
})
