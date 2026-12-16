import type { Rect } from '../../contracts/bridge'
import { fakeTabs } from '../../fakes'
import { createPlacer, scaleRect } from './placement.rules'

// placement against the in-memory tabs port.
const R: Rect = { x: 100, y: 50, width: 600, height: 400 }

async function setup(zoom = 1) {
  const tabs = fakeTabs()
  const a = await tabs.open({ title: 'A', url: 'https://a.test/one?q=1' })
  const b = await tabs.open({ title: 'B', url: 'https://b.test/' })
  if (!a.ok || !b.ok) throw new Error('open failed')
  let frame: (() => void) | null = null
  let frames = 0
  let z = zoom
  const showSpy = jest.spyOn(tabs, 'show')
  const placer = createPlacer({
    tabs,
    viewport: () => ({ width: 1280, height: 800 }),
    zoom: () => z,
    offset: () => ({ x: 0, y: 0 }),
    nextFrame(fn) {
      frames++
      frame = fn
      return () => void (frame = null)
    },
  })
  const tick = async (): Promise<void> => {
    const f = frame
    frame = null
    f?.()
    await new Promise((r) => setImmediate(r))
  }
  return {
    tabs,
    placer,
    a: a.id,
    b: b.id,
    tick,
    showSpy,
    frames: () => frames,
    setZoom: (n: number) => void (z = n),
  }
}

describe('show places the view, scaled by zoom, one at a time', () => {
  it('the rect is scaled by the main view zoom factor', async () => {
    expect(scaleRect(R, 1.5, { x: 0, y: 10 })).toEqual({ x: 150, y: 85, width: 900, height: 600 })
    const s = await setup(1.25)
    const p = s.placer.show(s.a, R)
    await s.tick()
    expect(await p).toEqual({ ok: true })
    expect(s.tabs.shown()).toEqual({
      id: s.a,
      rect: { x: 125, y: 63, width: 750, height: 500 },
    })
  })

  it('showing another tab hides the first', async () => {
    const s = await setup()
    const p1 = s.placer.show(s.a, R)
    await s.tick()
    await p1
    const p2 = s.placer.show(s.b, R)
    await s.tick()
    await p2
    expect(s.tabs.shown()?.id).toBe(s.b)
    expect((await s.tabs.list()).filter((t) => t.shown).map((t) => t.id)).toEqual([s.b])
  })

  it('an unknown tab is not_found', async () => {
    const s = await setup()
    const p = s.placer.show('nope', R)
    await s.tick()
    expect(await p).toEqual({ ok: false, code: 'not_found' })
  })
})

describe('the latest rect, at most once per frame', () => {
  it('many shows before a frame apply once, with the last rect', async () => {
    const s = await setup()
    const calls = [1, 2, 3, 4, 5].map((i) => s.placer.show(s.a, { ...R, x: i * 10 }))
    expect(s.showSpy).not.toHaveBeenCalled()
    expect(s.frames()).toBe(1)
    await s.tick()
    expect(await Promise.all(calls)).toEqual(Array(5).fill({ ok: true }))
    expect(s.showSpy).toHaveBeenCalledTimes(1)
    expect(s.tabs.shown()?.rect.x).toBe(50)
  })

  it('a rect with no area or wholly outside the viewport hides', async () => {
    const s = await setup()
    const p = s.placer.show(s.a, R)
    await s.tick()
    await p
    for (const rect of [
      { ...R, width: 0 },
      { ...R, height: 0 },
      { x: 5000, y: 0, width: 100, height: 100 },
      { x: -500, y: 0, width: 100, height: 100 },
    ]) {
      const q = s.placer.show(s.a, rect)
      await s.tick()
      expect(await q).toEqual({ ok: true })
      expect(s.tabs.shown()).toBeNull()
      const again = s.placer.show(s.a, R)
      await s.tick()
      await again
      expect(s.tabs.shown()?.id).toBe(s.a)
    }
  })

  it('a hide after a show in the same frame wins', async () => {
    const s = await setup()
    const p = s.placer.show(s.a, R)
    await s.placer.hide(s.a)
    await s.tick()
    expect(await p).toEqual({ ok: true })
    expect(s.showSpy).not.toHaveBeenCalled()
    expect(s.tabs.shown()).toBeNull()
  })
})

describe('hide, and a navigation hides every shown tab', () => {
  it('hide removes the view; the tab stays listed', async () => {
    const s = await setup()
    const p = s.placer.show(s.a, R)
    await s.tick()
    await p
    expect(await s.placer.hide(s.a)).toEqual({ ok: true })
    expect(s.tabs.shown()).toBeNull()
    expect(await s.tabs.list()).toHaveLength(2)
    expect(await s.placer.hide('nope')).toEqual({ ok: false, code: 'not_found' })
  })

  it('hideAll leaves no tab shown, even one still waiting for its frame', async () => {
    const s = await setup()
    const first = s.placer.show(s.a, R)
    await s.tick()
    await first
    const waiting = s.placer.show(s.b, R) // the web app re-sends show as the page unloads
    await s.placer.hideAll() // main-frame navigation or reload
    await s.tick()
    await waiting
    expect(s.tabs.shown()).toBeNull()
    expect((await s.tabs.list()).some((t) => t.shown)).toBe(false)
  })
})
