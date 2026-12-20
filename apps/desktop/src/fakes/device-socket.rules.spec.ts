import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { rpcFrameSchema } from '../contracts/device'
import { fakeDeviceSocket, rawText, type FakeDeviceSocket } from './device-socket'

// Grover's side of the socket plays
// the relay for it hears hello and notifications, and calls tools the way `local_call` does.
const manifest = {
  v: 1,
  platform: 'linux',
  osVersion: '6.1',
  appVersion: '0.1.0',
  capabilities: { 'browser.tabs': { version: 1, on: true, paused: false, permissions: {} } },
}
const hello = { type: 'hello', protocol: '1.2', manifest, tools: [] }
let sock: FakeDeviceSocket
let ws: WebSocket | null = null
const dial = async (headers: Record<string, string> = {}): Promise<WebSocket> => {
  const c = new WebSocket(sock.url, { headers })
  await new Promise<void>((resolve, reject) => (c.once('open', resolve), c.once('error', reject)))
  ws = c
  return c
}
const send = (c: WebSocket, v: unknown): void => c.send(JSON.stringify(v))

beforeEach(async () => {
  sock = await fakeDeviceSocket()
})
afterEach(async () => {
  ws?.terminate()
  ws = null
  await sock.close()
})

describe('the device dials out; the fake only listens on 127.0.0.1', () => {
  it('a protocol hello with its manifest is heard and parsed; a manifest frame too', async () => {
    const c = await dial()
    send(c, hello)
    await sock.waitForHello()
    expect(sock.hellos[0]).toMatchObject({ protocol: '1.2', manifest: { platform: 'linux' } })
    send(c, { type: 'manifest', manifest })
    await new Promise((r) => setTimeout(r, 30))
    expect(sock.manifests).toEqual([manifest])
    expect(sock.connected()).toBe(true)
    expect(sock.rejected).toEqual([])
  })

  it('a frame the contract refuses is kept in rejected, not trusted', async () => {
    const c = await dial()
    send(c, { type: 'rpc', callId: 'nope' })
    send(c, hello)
    await sock.waitForHello()
    expect(sock.rejected).toEqual([{ type: 'rpc', callId: 'nope' }])
  })

  it('accept can refuse an upgrade (no token)', async () => {
    await sock.close()
    sock = await fakeDeviceSocket({ accept: (r) => r.headers.authorization === 'Bearer grv_dt_ok' })
    await expect(dial()).rejects.toBeDefined()
    await dial({ authorization: 'Bearer grv_dt_ok' })
    expect(sock.upgrades).toHaveLength(1)
  })
})

describe('call plays the relay', () => {
  it('a request goes down in an rpc frame and the answer on the same callId comes back', async () => {
    const c = await dial()
    c.on('message', (d) => {
      const f = rpcFrameSchema.parse(JSON.parse(rawText(d)))
      const m = f.message as unknown as { id: number; method: string }
      send(c, {
        type: 'rpc',
        callId: f.callId,
        message: { jsonrpc: '2.0', id: m.id, result: { echoed: m.method } },
      })
    })
    const out = await sock.call('tools/list')
    expect(out).toMatchObject({ kind: 'answer', message: { result: { echoed: 'tools/list' } } })
  })

  it('a failure frame comes back as a failure', async () => {
    const c = await dial()
    c.on('message', (d) =>
      send(c, {
        type: 'rpc',
        callId: rpcFrameSchema.parse(JSON.parse(rawText(d))).callId,
        failure: { code: 'device_paused' },
      }),
    )
    expect(await sock.call('ping')).toEqual({ kind: 'failure', failure: { code: 'device_paused' } })
  })

  it('a drop mid-call at the relay rejects the call and the fake sees no device', async () => {
    const c = await dial()
    c.on('message', () => sock.drop())
    await expect(sock.call('tools/call', { name: 'snapshot' })).rejects.toThrow(/dropped/)
    expect(sock.connected()).toBe(false)
  })

  it('with no device connected a call says so', async () => {
    await expect(sock.call('ping')).rejects.toThrow(/no device/)
  })
})

describe('notifications and frames', () => {
  it('tab, step and frame notifications are parsed and kept in order', async () => {
    const c = await dial()
    const note = (method: string, params: unknown) =>
      send(c, { type: 'rpc', callId: randomUUID(), message: { jsonrpc: '2.0', method, params } })
    note('notifications/grover/tab', {
      tab: 't1',
      state: 'open',
      title: 'X',
      url: 'https://x.test/',
      loading: false,
    })
    note('notifications/grover/step', {
      tab: 't1',
      callId: 'c1',
      tool: 'read',
      state: 'started',
      summary: 'read e2',
    })
    await sock.waitForNotification('notifications/grover/step')
    expect(sock.notifications.map((n) => n.method)).toEqual([
      'notifications/grover/tab',
      'notifications/grover/step',
    ])
  })

  it('setFrames sends grover/frames { tab, fps } down', async () => {
    const c = await dial()
    const got = new Promise<unknown>((resolve) =>
      c.once('message', (d) => resolve(JSON.parse(rawText(d)))),
    )
    sock.setFrames('t1', 0)
    expect(await got).toMatchObject({
      type: 'rpc',
      message: { method: 'grover/frames', params: { tab: 't1', fps: 0 } },
    })
  })
})

describe('the fake is as strict as the socket', () => {
  it('a pre-protocol hello (vendor, platform, helperVersion) is rejected, not heard', async () => {
    const c = await dial()
    const old = {
      type: 'hello',
      helperVersion: '0.1.0',
      osVersion: '6.1',
      permissions: {},
      paused: false,
      tools: [],
      vendor: 'grover-desktop',
      platform: 'linux',
    }
    send(c, old)
    await new Promise((r) => setTimeout(r, 30))
    expect(sock.hellos).toEqual([])
    expect(sock.rejected).toHaveLength(1)
  })

  it('notifications go down without an id', async () => {
    const c = await dial()
    const got = new Promise<unknown>((resolve) =>
      c.once('message', (d) => resolve(JSON.parse(rawText(d)))),
    )
    sock.notify('notifications/initialized')
    expect(await got).toMatchObject({ message: { method: 'notifications/initialized' } })
  })

  it('a frame over 2 MB closes the connection', async () => {
    const c = await dial()
    const closed = new Promise<void>((resolve) => c.once('close', () => resolve()))
    c.send('x'.repeat(2_000_001))
    await closed
  })
})
