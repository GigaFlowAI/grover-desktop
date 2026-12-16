import { MAX_LIVE_TABS, tabActionSchema, type TabEvent } from '../contracts/tabs'
import { FAKE_JPEG_BASE64, fakeTabs } from './tabs'

// the fake keeps the port's rules, so a
// shell or device spec that passes against it is not trusting something the real port won't do.
const page = { title: 'Cart', lines: ['- button "Buy" [ref=e1]', '- link "Home" [ref=e2]'] }
const open = (t: ReturnType<typeof fakeTabs>, url = 'https://shop.test/cart') =>
  t.open({ title: 'Cart', url }).then((r) => (r.ok ? r.id : 'failed'))

describe('fakeTabs is a TabsPort', () => {
  it('opens a tab, lists it by origin and path only, and says so on events', async () => {
    const t = fakeTabs({ 'https://shop.test/cart?x=1': page })
    const seen: TabEvent[] = []
    t.events((e) => seen.push(e))
    const id = await open(t, 'https://shop.test/cart?x=1')
    expect(await t.list()).toEqual([
      { id, title: 'Cart', url: 'https://shop.test/cart', loading: false, shown: false },
    ])
    expect(seen.map((e) => e.type)).toEqual(['changed'])
  })

  it('the 9th open is busy', async () => {
    const t = fakeTabs()
    for (let i = 0; i < MAX_LIVE_TABS; i++) expect(await open(t)).not.toBe('failed')
    expect(await t.open({ title: 'x', url: 'https://x.test/' })).toEqual({
      ok: false,
      code: 'busy',
    })
    const [first] = await t.list()
    await t.close(first!.id)
    expect((await t.open({ title: 'x', url: 'https://x.test/' })).ok).toBe(true)
  })

  it('one tab is shown at a time; showing another hides the first', async () => {
    const t = fakeTabs()
    const [a, b] = [await open(t), await open(t)]
    const rect = { x: 1, y: 2, width: 3, height: 4 }
    await t.show(a, rect)
    await t.show(b, rect)
    expect((await t.list()).map((v) => [v.id, v.shown])).toEqual([
      [a, false],
      [b, true],
    ])
    await t.hide(b)
    expect(t.shown()).toBeNull()
  })

  it('an unknown id is not_found on every call', async () => {
    const t = fakeTabs()
    const rect = { x: 0, y: 0, width: 1, height: 1 }
    const opts = { quality: 70, maxWidth: 800, maxBytes: 100_000 }
    const out = [
      await t.show('nope', rect),
      await t.hide('nope'),
      await t.close('nope'),
      await t.act('nope', { type: 'read' }),
      await t.snapshot('nope'),
      await t.capture('nope', opts),
    ]
    expect(out.every((o) => !o.ok && o.code === 'not_found')).toBe(true)
  })
})

describe('refs come from the last snapshot', () => {
  it('a click before any snapshot is stale_ref and sends no input', async () => {
    const t = fakeTabs({ 'https://shop.test/cart': page })
    const id = await open(t)
    expect(await t.act(id, { type: 'click', ref: 'e1' })).toEqual({ ok: false, code: 'stale_ref' })
    expect(t.inputs).toEqual([])
  })

  it('after a snapshot the ref works; after a navigation it is stale again', async () => {
    const t = fakeTabs({ 'https://shop.test/cart': page })
    const id = await open(t)
    const snap = await t.snapshot(id)
    expect(snap.ok && snap.lines).toEqual(page.lines)
    expect((await t.act(id, { type: 'click', ref: 'e1' })).ok).toBe(true)
    await t.act(id, { type: 'navigate', url: 'https://shop.test/other' })
    expect(await t.act(id, { type: 'click', ref: 'e1' })).toEqual({ ok: false, code: 'stale_ref' })
    expect(t.inputs.map((i) => i.action.type)).toEqual(['click', 'navigate'])
  })

  it('a ref the page never had is stale_ref', async () => {
    const t = fakeTabs({ 'https://shop.test/cart': page })
    const id = await open(t)
    await t.snapshot(id)
    expect(await t.act(id, { type: 'click', ref: 'e99' })).toEqual({ ok: false, code: 'stale_ref' })
  })

  it('read answers the page text', async () => {
    const t = fakeTabs({ 'https://shop.test/cart': { ...page, text: 'Your cart is empty' } })
    const id = await open(t)
    const out = await t.act(id, tabActionSchema.parse({ type: 'read' }))
    expect(out.ok && out.data).toBe('Your cart is empty')
  })
})

describe('capture and failures', () => {
  it('capture returns a JPEG and, for a ref, its landmark lines', async () => {
    const t = fakeTabs({ 'https://shop.test/cart': page })
    const id = await open(t)
    await t.snapshot(id)
    const out = await t.capture(id, { quality: 70, maxWidth: 1600, maxBytes: 300_000, ref: 'e1' })
    expect(out.ok && out.jpeg).toBe(FAKE_JPEG_BASE64)
    expect(Buffer.from(FAKE_JPEG_BASE64, 'base64').subarray(0, 3)).toEqual(
      Buffer.from([0xff, 0xd8, 0xff]),
    )
    expect(out.ok && out.landmark).toEqual(['- button "Buy" [ref=e1]'])
  })

  it('a failed tab is gone, says why, and is not_found afterwards', async () => {
    const t = fakeTabs()
    const seen: TabEvent[] = []
    const id = await open(t)
    t.events((e) => seen.push(e))
    t.fail(id, 'pane_crashed')
    expect(seen).toEqual([{ type: 'failed', id, reason: 'pane_crashed' }])
    expect(await t.snapshot(id)).toEqual({ ok: false, code: 'not_found' })
  })
})

describe('the fake refuses what the real port would', () => {
  it('reload makes refs stale, and capture of a stale ref is stale_ref', async () => {
    const t = fakeTabs({ 'https://shop.test/cart': page })
    const id = await open(t)
    await t.snapshot(id)
    const opts = { quality: 70, maxWidth: 800, maxBytes: 100_000, ref: 'e1' }
    expect((await t.capture(id, opts)).ok).toBe(true)
    await t.act(id, { type: 'history', step: 'reload' })
    expect(await t.capture(id, opts)).toEqual({ ok: false, code: 'stale_ref' })
  })

  it('a file: url is invalid', async () => {
    expect(await fakeTabs().open({ title: 'x', url: 'file:///etc/passwd' })).toEqual({
      ok: false,
      code: 'invalid',
    })
  })
})
