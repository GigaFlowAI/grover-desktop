import { BRIDGE_CHANNELS, type TabId } from '../../contracts/bridge'
import type { IpcSender } from '../../contracts/ipc'
import { fakeCanvasTab } from '../../fakes/canvas'
import { createProfileBridge, memoryProfileJar } from '../device/view/profile-bridge'
import { viewRig } from '../device/view/testing'
import { createSetup } from '../setup/setup'
import { createBridge } from './bridge-handlers'

// the native overlay. The web shows
// a page of Grover's view on this desktop with `tabs.show(id, rect)`, by the page id the API gave
// it; `tabs.list` still answers work tabs only; an id this desktop doesn't have is refused (the
// web falls back to frames); and the shown page's input is reported, the id only.

const ORIGIN = 'https://app.example.test'
const main: IpcSender = { url: `${ORIGIN}/canvas`, isMainFrame: true }
const R = { x: 10, y: 10, width: 400, height: 300 }

async function setup() {
  const v = viewRig()
  const page = await v.page('me')
  const work = await v.tabs.open({ title: 'Cart', url: 'https://shop.test/cart' })
  if (!work.ok) throw new Error('open')
  let t = 0
  const bridge = createBridge({
    origin: ORIGIN,
    tabs: v.tabs,
    shellVersion: '1.2.3',
    platform: 'linux',
    device: () => ({ paired: true, connected: true }),
    setup: createSetup({
      origin: ORIGIN,
      device: () => null,
      texts: () => null,
      openExternal: () => Promise.resolve(),
      log: () => undefined,
    }),
    profile: createProfileBridge(memoryProfileJar()),
    canvas: fakeCanvasTab(ORIGIN),
    now: () => t,
    placement: {
      viewport: () => ({ width: 1280, height: 800 }),
      zoom: () => 1,
      offset: () => ({ x: 0, y: 0 }),
      nextFrame: (fn) => {
        const h = setTimeout(fn, 0)
        return () => clearTimeout(h)
      },
    },
  })
  const call = (k: 'tabsList' | 'tabsShow' | 'tabsHide', raw: unknown) =>
    bridge.handlers[BRIDGE_CHANNELS[k].channel]?.(main, raw)
  return { v, page, work: work.id, bridge, call, at: (ms: number) => void (t = ms) }
}

describe('a view page is shown over the canvas by its id', () => {
  it('show places the view page; hide takes it away', async () => {
    const s = await setup()
    expect(await s.call('tabsShow', { id: s.page, rect: R })).toBeNull()
    expect(s.v.tabs.shown()).toEqual({ id: s.page, rect: R })
    expect(await s.call('tabsHide', { id: s.page })).toBeNull()
    expect(s.v.tabs.shown()).toBeNull()
  })

  it('showing a view page hides the work tab shown before it (one at a time)', async () => {
    const s = await setup()
    await s.call('tabsShow', { id: s.work, rect: R })
    await s.call('tabsShow', { id: s.page, rect: R })
    expect(s.v.tabs.shown()?.id).toBe(s.page)
  })

  it('an id this desktop doesn’t have is refused, so the web falls back to frames', async () => {
    const s = await setup()
    expect(await s.call('tabsShow', { id: 'tab-elsewhere', rect: R })).toEqual({
      code: 'not_found',
    })
    expect(await s.call('tabsHide', { id: 'tab-elsewhere' })).toEqual({ code: 'not_found' })
    expect(s.v.tabs.shown()).toBeNull()
  })

  it('tabs.list (and its push) answer work tabs only, even while a view page is shown', async () => {
    const s = await setup()
    await s.call('tabsShow', { id: s.page, rect: R })
    const list = (await s.call('tabsList', undefined)) as { id: TabId }[]
    expect(list.map((t) => t.id)).toEqual([s.work])
    expect((await s.bridge.list()).map((t) => t.id)).toEqual([s.work])
  })
})

describe('the shown view page’s input is reported, the id only', () => {
  it('shown only, once a second', async () => {
    const s = await setup()
    const heard: unknown[][] = []
    const off = s.bridge.onInput((...args: unknown[]) => void heard.push(args))
    s.v.tabs.personInput(s.page) // not shown yet
    await s.call('tabsShow', { id: s.page, rect: R })
    s.v.tabs.personInput(s.page)
    s.at(500)
    s.v.tabs.personInput(s.page)
    expect(heard).toEqual([[s.page]])
    s.at(1_000)
    s.v.tabs.personInput(s.page)
    expect(heard).toEqual([[s.page], [s.page]])
    await s.call('tabsHide', { id: s.page })
    s.at(5_000)
    s.v.tabs.personInput(s.page)
    expect(heard).toHaveLength(2)
    off()
  })
})
