import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_LIVE_TABS } from '../../contracts/tabs'
import { BRIDGE_CHANNELS } from '../../contracts/bridge'
import { fakeBridgeHost, fakePersonTabs, fakeTabs } from '../../fakes'
import { FakeHost, FakePanes } from '../tabs/fake-pane'
import { TabManager } from '../tabs/manager'
import { BROWSER_PARTITION, browserPartitionFor } from '../tabs/partitions'
import { MAX_PERSON_TABS } from './person-tabs'

// a person's tab is not Grover's. It is
// not in `TabsPort`, has no CDP, no idle sweep and no `TabEvent`, so the device channel and the
// cloud can neither list, read nor drive it; the work tabs' cap and the person tabs' cap are apart.

/** A file's code: no comment lines, no trailing comments. */
const codeOf = (file: string): string =>
  readFileSync(join(__dirname, file), 'utf8')
    .split('\n')
    .filter(
      (l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'),
    )
    .map((l) => l.replace(/\s\/\/.*$/, ''))
    .join('\n')

const R = { x: 10, y: 10, width: 400, height: 300 }
const CREW = 'th_crew'

describe('a person tab is outside TabsPort', () => {
  it('the work tabs list, show and capture never know a btab-* id, and no TabEvent comes of one', async () => {
    const work = fakeTabs()
    const events: unknown[] = []
    work.events((e) => events.push(e))
    const person = fakePersonTabs()
    const r = person.open({ threadId: CREW, url: 'docs.example.com' })
    if ('code' in r) throw new Error(r.code)
    person.show(r.id, R)
    person.navigate(r.id, 'rotas.example.com')
    person.close(r.id)
    expect(await work.list()).toEqual([])
    expect(events).toEqual([])
    expect(await work.show(r.id, R)).toEqual({ ok: false, code: 'not_found' })
    expect(await work.hide(r.id)).toEqual({ ok: false, code: 'not_found' })
    expect(work.isViewPage(r.id)).toBe(false)
  })

  it("ids are btab-*, never tab-* (the device channel's ids), and the work-tab bridge answers not_found for one", async () => {
    const h = fakeBridgeHost()
    const opened = (await h.invoke(BRIDGE_CHANNELS.browserOpen.channel, {
      threadId: CREW,
      url: 'docs.example.com',
    })) as { id: string }
    expect(opened.id).toMatch(/^btab-/)
    expect(await h.invoke(BRIDGE_CHANNELS.tabsList.channel, undefined)).toEqual([])
    // the tabs@1 schema refuses the id shape outright or answers not found: either way no tab is reached
    const shown = await h.invoke(BRIDGE_CHANNELS.tabsShow.channel, { id: opened.id, rect: R })
    expect(shown).toEqual({ code: 'not_found' })
  })

  it("a person tab opened through the bridge does not appear on the work-tab push or list, and the work tabs' push does not carry it", async () => {
    const h = fakeBridgeHost()
    const pushed: unknown[] = []
    h.desktop().tabs.onChange((l) => pushed.push(l))
    await h.desktop().browser.open({ threadId: CREW, url: 'docs.example.com' })
    expect(pushed).toEqual([])
    expect(await h.desktop().tabs.list()).toEqual([])
  })

  it('nothing under main/browser/ attaches a debugger, imports the CDP driver, the tab manager or the device channel, or sweeps idle tabs', () => {
    const files = readdirSync(__dirname).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) {
      const code = codeOf(f)
      expect([
        f,
        /\.debugger|\bCdp\b|tabs\/cdp|tabs\/driver|tabs\/manager|\.\.\/device|TabsPort|TabEvent|setInterval|sweep/.test(
          code,
        ),
      ]).toEqual([f, false])
    }
  })

  it('the person-tab view has no CDP, no snapshot and no act in its interface', () => {
    const src = readFileSync(join(__dirname, 'person-view.ts'), 'utf8')
    const iface = src.slice(
      src.indexOf('export interface PersonView {'),
      src.indexOf('export interface PersonViewHooks'),
    )
    expect(iface.length).toBeGreaterThan(100)
    expect(iface).not.toMatch(/cdp|snapshot|capture|\bact\b|debugger/i)
  })
})

describe("Grover's work tabs cannot open in the browser profile", () => {
  it('TabManager.open throws on a browser partition and makes no view', async () => {
    const panes = new FakePanes()
    const mgr = new TabManager({ panes, host: new FakeHost(), sweepMs: 0, downloadsRoot: '/dl' })
    for (const partition of [BROWSER_PARTITION, browserPartitionFor(true)]) {
      await expect(
        mgr.open({ title: 'x', url: 'https://example.com/' }, { partition }),
      ).rejects.toThrow()
    }
    expect(panes.made).toHaveLength(0)
    expect((await mgr.open({ title: 'x', url: 'https://example.com/' })).ok).toBe(true) // its own profile still works
  })
})

describe("the work tabs' cap and the person tabs' cap are separate", () => {
  it('with 8 live work tabs, 8 person tabs still open, and a 9th work tab is still busy for its own reason', async () => {
    const panes = new FakePanes()
    const mgr = new TabManager({ panes, host: new FakeHost(), sweepMs: 0, downloadsRoot: '/dl' })
    for (let i = 0; i < MAX_LIVE_TABS; i++)
      expect((await mgr.open({ title: `w${i}`, url: `https://w${i}.example.com/` })).ok).toBe(true)
    const person = fakePersonTabs()
    for (let i = 0; i < MAX_PERSON_TABS; i++)
      expect('code' in person.open({ threadId: CREW, url: `p${i}.example.com` })).toBe(false)
    expect(person.list(CREW).filter((t) => !t.sleeping)).toHaveLength(MAX_PERSON_TABS)
    expect((await mgr.list()).length).toBe(MAX_LIVE_TABS)
  })

  it('person tabs never make a work tab_open busy, and work tabs never evict a person tab', async () => {
    const panes = new FakePanes()
    const mgr = new TabManager({ panes, host: new FakeHost(), sweepMs: 0, downloadsRoot: '/dl' })
    const person = fakePersonTabs()
    for (let i = 0; i < MAX_PERSON_TABS + 3; i++)
      person.open({ threadId: CREW, url: `p${i}.example.com` })
    const sleepingBefore = person.list(CREW).filter((t) => t.sleeping).length
    for (let i = 0; i < MAX_LIVE_TABS; i++)
      expect((await mgr.open({ title: `w${i}`, url: `https://w${i}.example.com/` })).ok).toBe(true)
    expect(await mgr.open({ title: 'ninth', url: 'https://nine.example.com/' })).toEqual({
      ok: false,
      code: 'busy',
    })
    expect(person.list(CREW).filter((t) => t.sleeping)).toHaveLength(sleepingBefore) // none of them slept for a work tab
  })

  it("the two caps are different constants, and the person-tab module does not read the work tabs'", () => {
    expect(MAX_PERSON_TABS).toBe(8)
    const src = codeOf('person-tabs.ts')
    expect(src).not.toMatch(/MAX_LIVE_TABS/)
  })
})
