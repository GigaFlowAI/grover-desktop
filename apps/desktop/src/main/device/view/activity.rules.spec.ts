import type { TabId } from '../../../contracts/bridge'
import { fakeBridgeHost, fakeTabs } from '../../../fakes'
import { FakeHost, FakePanes } from '../../tabs/fake-pane'
import { TabManager } from '../../tabs/manager'
import { createActivity, INPUT_REPORT_MS, isPersonInput } from './activity'

// with the native view over the canvas the person's input
// goes to the page directly, so the web is told that input happened, for the cloud's 5-second
// driver rule: for the tab shown now only, at most once a second a tab, and the id only.

const rect = { x: 10, y: 10, width: 400, height: 300 }

function gate(shown: TabId | null = 't1') {
  let t = 0
  const reports: unknown[][] = []
  let current = shown
  const a = createActivity({
    shown: () => current,
    report: (...args: unknown[]) => void reports.push(args),
    now: () => t,
  })
  return {
    a,
    reports,
    at: (ms: number) => void (t = ms),
    show: (id: TabId | null) => void (current = id),
  }
}

describe('the activity rule', () => {
  it('the shown tab only', () => {
    const g = gate('t1')
    g.a.input('t2')
    expect(g.reports).toEqual([])
    g.a.input('t1')
    expect(g.reports).toEqual([['t1']])
    g.show(null)
    g.at(5_000)
    g.a.input('t1')
    expect(g.reports).toHaveLength(1)
  })

  it('at most once a second a tab', () => {
    const g = gate('t1')
    g.a.input('t1')
    g.at(INPUT_REPORT_MS - 1)
    g.a.input('t1')
    expect(g.reports).toHaveLength(1)
    g.at(INPUT_REPORT_MS)
    g.a.input('t1')
    expect(g.reports).toHaveLength(2)
    expect(INPUT_REPORT_MS).toBe(1_000)
  })

  it('each tab has its own second', () => {
    const g = gate('t1')
    g.a.input('t1')
    g.show('t2')
    g.at(10)
    g.a.input('t2')
    expect(g.reports).toEqual([['t1'], ['t2']])
  })

  it('the report is the id and nothing else', () => {
    const g = gate('t1')
    g.a.input('t1')
    expect(g.reports[0]).toEqual(['t1'])
  })

  it.each(['mouseDown', 'keyDown', 'rawKeyDown', 'char', 'mouseWheel', 'gestureScrollBegin'])(
    '%s is the person acting',
    (type) => expect(isPersonInput(type)).toBe(true),
  )

  it.each(['mouseMove', 'mouseEnter', 'mouseLeave', 'mouseUp', 'keyUp', 'undefined'])(
    '%s alone is not input',
    (type) => expect(isPersonInput(type)).toBe(false),
  )
})

describe('the tabs port hears the shown tab only, never a step', () => {
  it('a pane’s input reaches onInput only while its tab is shown', async () => {
    const panes = new FakePanes()
    const m = new TabManager({ panes, host: new FakeHost(), sweepMs: 0, downloadsRoot: '/dl' })
    const opened = await m.open({ title: 'Shop', url: 'https://shop.test/' })
    if (!opened.ok) throw new Error('open')
    const heard: TabId[] = []
    const off = m.onInput((id) => heard.push(id))
    const pane = panes.made[0]
    pane?.emit('input')
    expect(heard).toEqual([])
    await m.show(opened.id, rect)
    pane?.emit('input')
    expect(heard).toEqual([opened.id])
    await m.hide(opened.id)
    pane?.emit('input')
    expect(heard).toEqual([opened.id])
    off()
    m.disposeAll()
  })
})

describe('the page’s tabs.onInput', () => {
  it('fires for the tab shown with tabs.show, once a second, with the id only', async () => {
    const tabs = fakeTabs()
    const host = fakeBridgeHost({ tabs })
    const d = host.desktop()
    const a = await tabs.open({ title: 'A', url: 'https://a.test/' })
    const b = await tabs.open({ title: 'B', url: 'https://b.test/' })
    if (!a.ok || !b.ok) throw new Error('open')
    const heard: unknown[][] = []
    const off = d.tabs.onInput((...args: unknown[]) => void heard.push(args))
    tabs.personInput(a.id) // not shown
    await d.tabs.show(a.id, rect)
    tabs.personInput(a.id)
    tabs.personInput(a.id) // the same second
    tabs.personInput(b.id) // not shown
    expect(heard).toEqual([[a.id]])
    await d.tabs.hide(a.id)
    tabs.personInput(a.id)
    expect(heard).toEqual([[a.id]])
    off()
  })

  it('a frame that is not the main view hears nothing', async () => {
    const tabs = fakeTabs()
    const host = fakeBridgeHost({ tabs })
    const a = await tabs.open({ title: 'A', url: 'https://a.test/' })
    if (!a.ok) throw new Error('open')
    await host.desktop().tabs.show(a.id, rect)
    const heard: TabId[] = []
    host.desktop(host.iframe).tabs.onInput((id) => heard.push(id))
    tabs.personInput(a.id)
    expect(heard).toEqual([])
  })
})
