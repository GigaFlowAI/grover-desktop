import { PROTOCOL } from '@grover/device-protocol'
import { backoffMs } from './socket'
import { rig, type Rig } from './testing'

let r: Rig | undefined
afterEach(async () => {
  await r?.close()
  r = undefined
})
const until = async (f: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms
  while (!f()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((res) => setTimeout(res, 10))
  }
}

describe('dials out only, hello, backoff', () => {
  it('backoff is 1, 2, 4 … 60 seconds', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 20].map(backoffMs)).toEqual([
      1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000,
    ])
  })

  it('the first frame is hello with the protocol and the manifest, and a bearer token', async () => {
    r = await rig()
    await r.pair()
    expect(r.socket.hellos[0]).toMatchObject({
      type: 'hello',
      protocol: PROTOCOL,
      manifest: { platform: 'linux', appVersion: '0.1.0' },
    })
    expect(Object.keys(r.socket.hellos[0]?.manifest.capabilities ?? {})).toEqual(['browser.tabs'])
    expect(r.socket.upgrades[0]?.headers.authorization).toBe('Bearer access-1')
    expect(r.socket.rejected).toEqual([])
  })

  it('an unpaired desktop dials nothing', async () => {
    r = await rig()
    await r.device.start()
    await new Promise((res) => setTimeout(res, 100))
    expect(r.socket.upgrades).toHaveLength(0)
    expect(r.device.state()).toBe('unpaired')
  })

  it('after a drop it reconnects, says hello again and answers', async () => {
    r = await rig()
    await r.pair()
    r.socket.drop()
    await until(() => r!.socket.hellos.length === 2)
    const out = await r.socket.call('ping')
    expect(out).toEqual({ kind: 'answer', message: { jsonrpc: '2.0', id: 1, result: {} } })
    expect(r.device.state()).toBe('connected')
  })

  it('an answer to a call asked on the dropped socket is not sent on the new one', async () => {
    r = await rig()
    await r.pair()
    const opened = await r.socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: 'https://shop.example/cart' },
    })
    expect(opened.kind).toBe('answer')
    const slow = r.socket.call('ping').catch(() => 'dropped')
    r.socket.drop()
    expect(await slow).toBe('dropped')
    await until(() => r!.socket.hellos.length === 2)
    expect(r.socket.rejected).toEqual([])
  })

  it('quitting sends one quitting frame, closes cleanly and never dials again', async () => {
    r = await rig()
    await r.pair()
    await r.device.quit()
    await until(() => !r!.socket.connected())
    expect(r.socket.quits()).toBe(1)
    expect(r.socket.rejected).toEqual([])
    await new Promise((res) => setTimeout(res, 100)) // longer than the rig's 20 ms backoff
    expect(r.socket.hellos).toHaveLength(1)
  })

  it('a drop or a plain stop says nothing of quitting (the API keeps the tabs)', async () => {
    r = await rig()
    await r.pair()
    r.socket.drop()
    await until(() => r!.socket.hellos.length === 2)
    await r.device.stop()
    await until(() => !r!.socket.connected())
    expect(r.socket.quits()).toBe(0)
  })

  it('quitting with no socket open sends nothing and resolves', async () => {
    r = await rig()
    await r.device.start()
    await r.device.quit()
    expect(r.socket.quits()).toBe(0)
  })

  it('a refused upgrade (401) refreshes the access token before the next try', async () => {
    r = await rig()
    await r.pair()
    r.api.expireAccess() // the socket now refuses the token the desktop holds
    r.socket.drop()
    await until(() => r!.api.refreshes.length > 0 && r!.socket.hellos.length === 2, 5000)
    expect(r.api.refreshes).toEqual(['refresh-1'])
    expect(r.secrets.value).toContain('refresh-2')
  })
})
