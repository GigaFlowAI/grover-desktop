import { createGate, createIdle } from './limits'
import { createRpc } from './rpc'
import type { Tools } from './tools'
import { CART_URL, rig, type Rig } from './testing'

let r: Rig | undefined
afterEach(async () => {
  await r?.close()
  r = undefined
  jest.useRealTimers()
})

describe('limits on the device', () => {
  it('4 calls run at once; the 5th is busy and does not run', async () => {
    const gate = createGate()
    const release: (() => void)[] = []
    const hold = (): Promise<string> => new Promise((res) => release.push(() => res('ok')))
    const running = [1, 2, 3, 4].map(() => gate.run(hold))
    expect(gate.inFlight()).toBe(4)
    const ran = jest.fn()
    expect(await gate.run(() => Promise.resolve(ran()))).toEqual({ kind: 'busy' })
    expect(ran).not.toHaveBeenCalled()
    release.forEach((f) => f())
    expect((await Promise.all(running)).every((x) => x.kind === 'done')).toBe(true)
    expect(gate.inFlight()).toBe(0)
    expect((await gate.run(() => Promise.resolve(1))).kind).toBe('done') // room again
  })

  it('a step that takes 30 seconds is a timeout', async () => {
    jest.useFakeTimers()
    const gate = createGate()
    const p = gate.run(() => new Promise<string>(() => undefined))
    await jest.advanceTimersByTimeAsync(29_999)
    expect(gate.inFlight()).toBe(1)
    await jest.advanceTimersByTimeAsync(1)
    expect(await p).toEqual({ kind: 'timeout' })
    expect(gate.inFlight()).toBe(0)
  })

  it('over rpc, a stuck call answers `timeout` and a 5th answers `busy` with a failed step', async () => {
    jest.useFakeTimers()
    const notices: unknown[] = []
    const never = new Promise<never>(() => undefined)
    const tools: Tools = {
      call: () => never,
      masker: () => undefined,
      forget: () => undefined,
    }
    const rpc = createRpc({
      tools,
      gate: createGate(),
      version: '0.1.0',
      log: () => undefined,
      notify: (n) => notices.push(n),
    })
    const call = (i: number) =>
      rpc.handle(
        {
          jsonrpc: '2.0',
          id: i,
          method: 'tools/call',
          params: { name: 'click', arguments: { tab: 't1', ref: 'e1' } },
        },
        `c${i}`,
      )
    const four = [1, 2, 3, 4].map(call)
    const fifth = await call(5)
    expect(JSON.stringify(fifth)).toContain('busy')
    await jest.advanceTimersByTimeAsync(30_000)
    for (const a of await Promise.all(four)) expect(JSON.stringify(a)).toContain('timeout')
    expect(notices).toContainEqual(
      expect.objectContaining({
        params: expect.objectContaining({ state: 'failed', code: 'timeout' }),
      }),
    )
  })

  it('a tab with no step for 30 minutes is closed; a step restarts the clock', async () => {
    jest.useFakeTimers()
    const idled: string[] = []
    const idle = createIdle({ onIdle: (t) => void idled.push(t) })
    idle.touch('t1')
    idle.touch('t2')
    await jest.advanceTimersByTimeAsync(29 * 60_000)
    idle.touch('t2') // a step on t2
    await jest.advanceTimersByTimeAsync(60_000)
    expect(idled).toEqual(['t1'])
    await jest.advanceTimersByTimeAsync(29 * 60_000)
    expect(idled).toEqual(['t1', 't2'])
    idle.stop()
  })

  it('idle, over the device: the tab is closed and reported failed (idle) once', async () => {
    r = await rig({ idleMs: 80 })
    await r.pair()
    await r.socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: CART_URL },
    })
    await r.socket.waitForNotification('notifications/grover/tab')
    await new Promise((res) => setTimeout(res, 300))
    expect(await r.tabs.list()).toEqual([])
    const notices = r.socket.notifications.filter((n) => n.method === 'notifications/grover/tab')
    expect(notices.map((n) => (n.params as { state: string; reason?: string }).state)).toEqual([
      'open',
      'failed',
    ])
    expect(notices[1]?.params).toMatchObject({ reason: 'idle' })
  })
})
