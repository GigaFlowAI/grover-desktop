import { outcomeOf, plainUrl, summaryOf } from './notify'
import { createMasker } from '../capture/mask'
import { CART, CART_URL, rig, type Rig } from './testing'

let r: Rig | undefined
afterEach(async () => {
  await r?.close()
  r = undefined
})
const params = (n: unknown): Record<string, unknown> =>
  (n as { params: Record<string, unknown> }).params
const until = async (f: () => boolean, ms = 3000): Promise<void> => {
  const end = Date.now() + ms
  while (!f()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((res) => setTimeout(res, 10))
  }
}

describe('tab_finish says its outcome in its own field', () => {
  it('only a settled tab_finish carries done or failed; nothing else does', () => {
    expect(outcomeOf('tab_finish', 'settled', { outcome: 'done' })).toEqual({ outcome: 'done' })
    expect(outcomeOf('tab_finish', 'settled', { outcome: 'failed' })).toEqual({ outcome: 'failed' })
    expect(outcomeOf('tab_finish', 'started', { outcome: 'done' })).toEqual({})
    expect(outcomeOf('tab_finish', 'failed', { outcome: 'done' })).toEqual({})
    expect(outcomeOf('click', 'settled', { outcome: 'done' })).toEqual({})
    expect(outcomeOf('tab_finish', 'settled', { outcome: 'maybe' })).toEqual({})
  })

  it('the settled tab_finish step sent up carries the outcome', async () => {
    r = await rig()
    await r.pair()
    await r.socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: CART_URL },
    })
    await r.socket.call('tools/call', {
      name: 'tab_finish',
      arguments: { tab: 't1', outcome: 'failed', summary: 'sold out' },
    })
    const finish = r.socket.notifications.filter(
      (n) => n.method === 'notifications/grover/step' && params(n)['tool'] === 'tab_finish',
    )
    expect(finish.map((n) => [params(n)['state'], params(n)['outcome']])).toEqual([
      ['started', undefined],
      ['settled', 'failed'],
    ])
    expect(r.socket.rejected).toEqual([])
  })
})

describe('a step per call, a tab notice per change', () => {
  it('a call sends started, then settled, with a one-line summary', async () => {
    r = await rig()
    await r.pair()
    r.tabs.setPage(`${CART_URL}?token=secret#x`, CART)
    await r.socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: `${CART_URL}?token=secret#x` },
    })
    await r.socket.call('tools/call', { name: 'snapshot', arguments: { tab: 't1' } })
    await r.socket.call('tools/call', { name: 'click', arguments: { tab: 't1', ref: 'e2' } })
    const steps = r.socket.notifications.filter((n) => n.method === 'notifications/grover/step')
    expect(steps.map((s) => [params(s)['tool'], params(s)['state']])).toEqual([
      ['tab_open', 'settled'], // a tab that does not exist yet has no `started`
      ['snapshot', 'started'],
      ['snapshot', 'settled'],
      ['click', 'started'],
      ['click', 'settled'],
    ])
    expect(params(steps[0])['summary']).toBe('open https://shop.example/cart') // no query
    expect(params(steps[3])['summary']).toBe('click e2')
    expect(JSON.stringify(r.socket.notifications)).not.toContain('secret')
  })

  it('a failed call is a failed step with its code', async () => {
    r = await rig()
    await r.pair()
    await r.socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: CART_URL },
    })
    await r.socket.call('tools/call', { name: 'click', arguments: { tab: 't1', ref: 'e50' } })
    const failed = r.socket.notifications.filter((n) => params(n)['state'] === 'failed')
    expect(failed.map((n) => params(n)['code'])).toEqual(['stale_ref'])
  })

  it('every tab change is a tab notice: url is origin and path only', async () => {
    r = await rig()
    await r.pair()
    await r.socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: `${CART_URL}?a=1` },
    })
    await r.socket.call('tools/call', { name: 'tab_close', arguments: { tab: 't1' } })
    await until(
      () =>
        r!.socket.notifications.filter((n) => n.method === 'notifications/grover/tab').length === 2,
    )
    const tabs = r.socket.notifications.filter((n) => n.method === 'notifications/grover/tab')
    expect(tabs.map((n) => params(n)['state'])).toEqual(['open', 'closed'])
    expect(params(tabs[0])['url']).toBe(CART_URL)
  })

  it('a crash is reported failed with its reason', async () => {
    r = await rig()
    await r.pair()
    await r.socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: CART_URL },
    })
    r.tabs.fail('t1', 'pane_crashed')
    await until(() => r!.socket.notifications.some((n) => params(n)['state'] === 'failed'))
    expect(
      params(r.socket.notifications.find((n) => params(n)['state'] === 'failed')),
    ).toMatchObject({
      tab: 't1',
      reason: 'pane_crashed',
    })
  })

  it('a summary masks text typed into a secret field and what was typed before', () => {
    const m = createMasker()
    m.lines(['- textbox "Password" [ref=e1]', '- textbox "Name" [ref=e2]'])
    expect(summaryOf('type', { ref: 'e1', text: 'hunter2' }, m)).toBe('type e1 •••')
    expect(summaryOf('type', { ref: 'e2', text: 'Ann' }, m)).toBe('type e2 "Ann"')
    m.remember('hunter2')
    expect(summaryOf('type', { ref: 'e2', text: 'my hunter2' }, m)).toBe('type e2 "my •••"')
    expect(summaryOf('tab_finish', { outcome: 'done', summary: 'used hunter2' }, m)).toBe(
      'finish done: used •••',
    )
  })

  it('a tab notice never carries a query', () => {
    expect(plainUrl('https://a.example/p?x=1#y')).toBe('https://a.example/p')
  })
})

describe('frames over the device socket', () => {
  it('a frame comes while the API asks and stops at fps 0; none before it asks', async () => {
    r = await rig()
    await r.pair()
    await r.socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: CART_URL },
    })
    await new Promise((res) => setTimeout(res, 150))
    expect(r.socket.notifications.some((n) => n.method === 'notifications/grover/frame')).toBe(
      false,
    )
    r.socket.setFrames('t1', 1)
    const f = await r.socket.waitForNotification('notifications/grover/frame')
    expect(params(f)).toMatchObject({ tab: 't1', seq: 0 })
    r.socket.setFrames('t1', 0)
    await new Promise((res) => setTimeout(res, 100))
    const seen = r.socket.notifications.filter(
      (n) => n.method === 'notifications/grover/frame',
    ).length
    await new Promise((res) => setTimeout(res, 1300))
    expect(
      r.socket.notifications.filter((n) => n.method === 'notifications/grover/frame'),
    ).toHaveLength(seen)
  })

  it('a drop ends the frames; none flow after the reconnect until asked again', async () => {
    r = await rig()
    await r.pair()
    await r.socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: CART_URL },
    })
    r.socket.setFrames('t1', 1)
    await r.socket.waitForNotification('notifications/grover/frame')
    r.socket.drop()
    await until(() => r!.socket.hellos.length === 2)
    const n = r.socket.notifications.filter((x) => x.method === 'notifications/grover/frame').length
    await new Promise((res) => setTimeout(res, 1300))
    expect(
      r.socket.notifications.filter((x) => x.method === 'notifications/grover/frame'),
    ).toHaveLength(n)
  })

  it('a frames request for a tab that does not exist is ignored', async () => {
    r = await rig()
    await r.pair()
    r.socket.setFrames('nope', 1)
    await new Promise((res) => setTimeout(res, 200))
    expect(r.socket.notifications.some((n) => n.method === 'notifications/grover/frame')).toBe(
      false,
    )
  })
})
