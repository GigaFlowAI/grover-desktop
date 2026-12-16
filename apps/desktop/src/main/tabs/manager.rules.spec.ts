import { MAX_LIVE_TABS, TAB_IDLE_MS, type TabEvent } from '../../contracts/tabs'
import { FakeHost, FakePanes } from './fake-pane'
import { TabManager } from './manager'

const setup = () => {
  const panes = new FakePanes()
  const host = new FakeHost()
  let t = 1_000
  const mgr = new TabManager({ panes, host, now: () => t, sweepMs: 0, downloadsRoot: '/dl' })
  const events: TabEvent[] = []
  mgr.events((e) => events.push(e))
  return { panes, host, mgr, events, advance: (ms: number) => void (t += ms) }
}
const open = async (m: TabManager, url = 'https://shop.test/cart?x=1#f', profile?: 'ephemeral') => {
  const r = await m.open({ title: 'Cart', url, ...(profile ? { profile } : {}) })
  if (!r.ok) throw new Error(r.code)
  return r.id
}
const rect = { x: 1, y: 2, width: 300, height: 200 }

describe('tabs are created only through open', () => {
  it('open makes the view, with no preload and the host partition, and lists origin and path', async () => {
    const { mgr, panes } = setup()
    const id = await open(mgr)
    expect(panes.made).toHaveLength(1)
    expect(panes.made[0]?.options.partition).toBe('persist:grover-tabs-me')
    expect(panes.made[0]?.options.downloadsDir).toBe(`/dl/${id}`)
    expect(panes.made[0]?.dbg.attaches).toBe(1)
    expect(await mgr.list()).toEqual([
      { id, title: 'shop.test', url: 'https://shop.test/cart', loading: false, shown: false },
    ])
  })

  it('a bad url creates nothing; ephemeral gets its own in-memory partition', async () => {
    const { mgr, panes } = setup()
    expect(await mgr.open({ title: 'x', url: 'file:///etc/passwd' })).toEqual({
      ok: false,
      code: 'invalid',
    })
    expect(panes.made).toHaveLength(0)
    await open(mgr, 'https://a.test/', 'ephemeral')
    await open(mgr, 'https://b.test/', 'ephemeral')
    const [a, b] = panes.made.map((p) => p.options.partition)
    expect(a).toMatch(/^grover-tab-/)
    expect(a).not.toBe(b)
  })
})

describe('eight live views', () => {
  it('the 9th open is busy and makes no view; a close frees a place', async () => {
    const { mgr, panes } = setup()
    const ids: string[] = []
    for (let i = 0; i < MAX_LIVE_TABS; i++) ids.push(await open(mgr, `https://s${i}.test/`))
    expect(await mgr.open({ title: 'ninth', url: 'https://nine.test/' })).toEqual({
      ok: false,
      code: 'busy',
    })
    expect(panes.made).toHaveLength(MAX_LIVE_TABS)
    await mgr.close(ids[0] as string)
    expect((await mgr.open({ title: 'ninth', url: 'https://nine.test/' })).ok).toBe(true)
  })

  it('simultaneous opens cannot pass the limit', async () => {
    const { mgr } = setup()
    const results = await Promise.all(
      Array.from({ length: MAX_LIVE_TABS + 3 }, (_, i) =>
        mgr.open({ title: 't', url: `https://s${i}.test/` }),
      ),
    )
    expect(results.filter((r) => r.ok)).toHaveLength(MAX_LIVE_TABS)
    expect(results.filter((r) => !r.ok && r.code === 'busy')).toHaveLength(3)
  })

  it('background throttling is off only while a step runs', async () => {
    const { mgr, panes } = setup()
    const id = await open(mgr)
    const pane = panes.made[0]!
    pane.dbg.answers.set('Accessibility.getFullAXTree', () => {
      expect(pane.throttling).toBe(false)
      return { nodes: [] }
    })
    await mgr.snapshot(id)
    expect(pane.throttleLog).toEqual([false, true])
  })
})

describe('show and hide', () => {
  it('shows one at a time and hiding keeps the page alive', async () => {
    const { mgr, host, panes } = setup()
    const a = await open(mgr)
    const b = await open(mgr, 'https://b.test/')
    await mgr.show(a, rect)
    await mgr.show(b, rect)
    expect((await mgr.list()).map((t) => t.shown)).toEqual([false, true])
    expect(host.removed).toContain(panes.made[0])
    await mgr.hide(b)
    expect(host.removed).toContain(panes.made[1])
    expect(host.released).toEqual([])
    expect(panes.made.every((p) => !p.destroyed)).toBe(true)
    expect(await mgr.show('nope', rect)).toEqual({ ok: false, code: 'not_found' })
    expect(await mgr.show(a, { ...rect, width: -1 })).toEqual({ ok: false, code: 'invalid' })
  })
})

describe('a tab is kept until closed or idle', () => {
  it('stays through quiet time under 30 minutes; a step restarts the clock', async () => {
    const { mgr, advance, events } = setup()
    const id = await open(mgr)
    advance(TAB_IDLE_MS - 1)
    mgr.sweepIdle()
    expect(await mgr.list()).toHaveLength(1)
    await mgr.snapshot(id)
    advance(TAB_IDLE_MS - 1)
    mgr.sweepIdle()
    expect(await mgr.list()).toHaveLength(1)
    expect(events.some((e) => e.type === 'failed')).toBe(false)
  })

  it('the person using a shown page natively keeps it past 30 minutes', async () => {
    const { mgr, advance, events, panes } = setup()
    const id = await open(mgr)
    expect((await mgr.show(id, rect)).ok).toBe(true)
    advance(TAB_IDLE_MS - 1)
    panes.made[0]!.emit('input')
    advance(TAB_IDLE_MS - 1)
    mgr.sweepIdle()
    expect(await mgr.list()).toHaveLength(1)
    expect(events.some((e) => e.type === 'failed')).toBe(false)
  })

  it('closes after 30 minutes with no step, says idle, and then answers not_found', async () => {
    const { mgr, advance, events, panes } = setup()
    const id = await open(mgr)
    advance(TAB_IDLE_MS)
    mgr.sweepIdle()
    expect(events.at(-1)).toEqual({ type: 'failed', id, reason: 'idle' })
    expect(panes.made[0]?.destroyed).toBe(true)
    expect(await mgr.snapshot(id)).toEqual({ ok: false, code: 'not_found' })
    expect(await mgr.close(id)).toEqual({ ok: false, code: 'not_found' })
  })

  it('tab_close closes at once and says closed', async () => {
    const { mgr, events } = setup()
    const id = await open(mgr)
    await mgr.close(id)
    expect(events.at(-1)).toEqual({ type: 'closed', id })
  })
})

describe('the debugger', () => {
  it('DevTools detaches the agent, the running step fails debugger_detached', async () => {
    const { mgr, panes, events } = setup()
    const id = await open(mgr)
    const pane = panes.made[0]!
    pane.dbg.answers.set('Accessibility.getFullAXTree', () => {
      pane.dbg.devtoolsOpened()
      return { nodes: [] }
    })
    expect(await mgr.snapshot(id)).toEqual({ ok: false, code: 'debugger_detached' })
    expect(events.at(-1)).toEqual({ type: 'failed', id, reason: 'debugger_detached' })
    expect(await mgr.snapshot(id)).toEqual({ ok: false, code: 'not_found' })
    expect(pane.dbg.attaches).toBe(1) // never re-attached
  })
})

describe('DevTools opened without a detach event', () => {
  it('opening DevTools on the view fails the tab debugger_detached', async () => {
    const { mgr, panes, events } = setup()
    const id = await open(mgr)
    panes.made[0]!.emit('devtools')
    expect(events.at(-1)).toEqual({ type: 'failed', id, reason: 'debugger_detached' })
    expect(await mgr.snapshot(id)).toEqual({ ok: false, code: 'not_found' })
  })
})

describe('a crashed view', () => {
  it('fails pane_crashed, fails the step that was waiting, then not_found', async () => {
    const { mgr, panes, events } = setup()
    const id = await open(mgr)
    const pane = panes.made[0]!
    pane.dbg.answers.set('Accessibility.getFullAXTree', () => new Promise(() => undefined)) // hangs
    const waiting = mgr.snapshot(id)
    await new Promise((r) => setImmediate(r))
    pane.emit('crashed')
    expect(await waiting).toEqual({ ok: false, code: 'pane_crashed' })
    expect(events.at(-1)).toEqual({ type: 'failed', id, reason: 'pane_crashed' })
    expect(pane.destroyed).toBe(true)
    expect(await mgr.act(id, { type: 'press', key: 'Enter' })).toEqual({
      ok: false,
      code: 'not_found',
    })
  })
})

describe('refs', () => {
  it('a click on a ref the last snapshot did not give sends no input', async () => {
    const { mgr, panes } = setup()
    const id = await open(mgr)
    const before = panes.made[0]!.dbg.sent.length
    expect(await mgr.act(id, { type: 'click', ref: 'e9' })).toMatchObject({
      ok: false,
      code: 'stale_ref',
    })
    expect(
      panes.made[0]!.dbg.sent.slice(before).filter((s) => s.method.startsWith('Input.')),
    ).toEqual([])
  })

  it('a ref after a navigation is stale', async () => {
    const { mgr, panes } = setup()
    const id = await open(mgr)
    const d = panes.made[0]!.dbg
    d.answers.set('Accessibility.getFullAXTree', () => ({
      nodes: [
        { nodeId: '1', role: { value: 'RootWebArea' }, childIds: ['2'] },
        { nodeId: '2', role: { value: 'button' }, name: { value: 'Buy' }, backendDOMNodeId: 5 },
      ],
    }))
    const s = await mgr.snapshot(id)
    expect(s).toMatchObject({ ok: true, lines: ['- button "Buy" [ref=e1]'] })
    await mgr.act(id, { type: 'navigate', url: 'https://shop.test/other' })
    expect(await mgr.act(id, { type: 'click', ref: 'e1' })).toMatchObject({ code: 'stale_ref' })
  })
})

describe('review fixes', () => {
  it('a failed open leaves no tab and releases the view', async () => {
    const { mgr, panes, host } = setup()
    const make = panes.create.bind(panes)
    panes.create = (o) => {
      const p = make(o)
      p.dbg.answers.set('Page.enable', () => Promise.reject(new Error('no renderer')))
      return p
    }
    expect((await mgr.open({ title: 'x', url: 'https://a.test/' })).ok).toBe(false)
    expect(await mgr.list()).toEqual([])
    expect(host.released).toContain(panes.made[0])
  })

  it('a tab that crashes while opening is not answered ok', async () => {
    const { mgr, panes } = setup()
    const make = panes.create.bind(panes)
    panes.create = (o) => {
      const p = make(o)
      p.dbg.answers.set('Page.enable', () => {
        p.emit('crashed')
        return {}
      })
      return p
    }
    expect(await mgr.open({ title: 'x', url: 'https://a.test/' })).toEqual({
      ok: false,
      code: 'pane_crashed',
    })
  })

  it('steps on one tab run one at a time', async () => {
    const { mgr, panes } = setup()
    const id = await open(mgr)
    const order: string[] = []
    let release!: () => void
    panes.made[0]!.dbg.answers.set('Accessibility.getFullAXTree', () => {
      order.push('snap-start')
      return new Promise((r) => (release = () => (order.push('snap-end'), r({ nodes: [] }))))
    })
    panes.made[0]!.dbg.answers.set('Page.getLayoutMetrics', () => {
      order.push('capture')
      return { cssVisualViewport: { clientWidth: 10, clientHeight: 10 } }
    })
    const a = mgr.snapshot(id)
    const b = mgr.capture(id, { quality: 50, maxWidth: 100, maxBytes: 5000 })
    await new Promise((r) => setImmediate(r))
    expect(order).toEqual(['snap-start'])
    release()
    await a
    await b
    expect(order.slice(0, 3)).toEqual(['snap-start', 'snap-end', 'capture'])
  })

  it('closing a tab answers a waiting step not_found; a new page makes refs stale', async () => {
    const { mgr, panes } = setup()
    const id = await open(mgr)
    panes.made[0]!.dbg.answers.set(
      'Accessibility.getFullAXTree',
      () => new Promise(() => undefined),
    )
    const waiting = mgr.snapshot(id)
    await new Promise((r) => setImmediate(r))
    await mgr.close(id)
    expect(await waiting).toEqual({ ok: false, code: 'not_found' })
  })

  it('a tab that is not http(s) lists no url', async () => {
    const { originAndPath } = await import('./manager')
    expect(originAndPath('about:blank')).toBe('')
    expect(originAndPath('https://a.test/p?q=1')).toBe('https://a.test/p')
  })
})

describe('a view page', () => {
  it('a view page opens in the given partition, guarded, with its file chooser intercepted', async () => {
    const { panes, mgr } = setup()
    const seen: string[] = []
    const r = await mgr.open(
      { title: 'View', url: 'https://example.com/' },
      {
        partition: 'grover-tab-0a1b2c3d-view',
        view: { blocked: ['trygrover.ai'], onCreated: (id) => seen.push(id) },
      },
    )
    if (!r.ok) throw new Error(r.code)
    const pane = panes.made[0]!
    expect(seen).toEqual([r.id])
    expect(pane.options.partition).toBe('grover-tab-0a1b2c3d-view')
    expect(pane.options.view).toEqual({ blocked: ['trygrover.ai'] })
    expect(pane.dbg.sent.map((s) => s.method)).toContain('Page.setInterceptFileChooserDialog')
  })

  it('a step during which the view page tried a download fails `download_refused`', async () => {
    const { panes, mgr } = setup()
    const r = await mgr.open(
      { title: 'View', url: 'https://example.com/' },
      { partition: 'grover-tab-0a1b2c3d-view', view: { blocked: [] } },
    )
    if (!r.ok) throw new Error(r.code)
    const pane = panes.made[0]!
    pane.loadURL = (url: string) => {
      pane.currentUrl = url
      pane.emit('download_refused')
      return Promise.resolve()
    }
    expect(
      await mgr.act(r.id, { type: 'navigate', url: 'https://example.com/f.zip' }),
    ).toMatchObject({
      ok: false,
      code: 'download_refused',
    })
  })

  it('a work tab never intercepts its file chooser', async () => {
    const { panes, mgr } = setup()
    await open(mgr)
    expect(panes.made[0]!.dbg.sent.map((s) => s.method)).not.toContain(
      'Page.setInterceptFileChooserDialog',
    )
  })
})
