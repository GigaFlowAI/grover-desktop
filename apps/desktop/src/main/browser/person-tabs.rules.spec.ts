import type { BrowserChanged } from '../../contracts/bridge'
import {
  DANA,
  fakeBrowserFiles,
  fakePersonTabsWithStore,
  fakePersonViews,
  savedFileFor,
  type FakePersonViews,
} from '../../fakes'
import {
  MAX_PERSON_ENTRIES_PER_CHAT,
  MAX_PERSON_TABS,
  createPersonTabs,
  type PersonTabs,
} from './person-tabs'

// the
// person-tab manager over in-memory views. Made-up chats, pages and people only.

const R = { x: 10, y: 10, width: 400, height: 300 }
const CREW = 'th_crew'
const FRONT = 'th_front_desk'

function setup() {
  const views: FakePersonViews = fakePersonViews()
  const logs: string[] = []
  let n = 0
  const tabs = createPersonTabs({
    views,
    placement: {
      viewport: () => ({ width: 1280, height: 800 }),
      zoom: () => 1,
      offset: () => ({ x: 0, y: 0 }),
    },
    uuid: () => `0a1b2c3d-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    log: (c) => void logs.push(c),
  })
  const events: BrowserChanged[] = []
  tabs.onChange((e) => events.push(e))
  return { views, tabs, logs, events }
}
const open = (t: PersonTabs, url: string, o: { threadId?: string; private?: boolean } = {}) => {
  const r = t.open({ threadId: o.threadId ?? CREW, url, ...(o.private ? { private: true } : {}) })
  if ('code' in r) throw new Error(r.code)
  return r.id
}
const site = (i: number): string => `site${i}.example.com`

describe('tabs belong to one chat', () => {
  it('open makes a btab-<uuid> in that chat; list answers this chat only', () => {
    const { tabs, views } = setup()
    const a = open(tabs, 'docs.example.com')
    const b = open(tabs, 'rotas.example.com', { threadId: FRONT })
    expect(a).toMatch(/^btab-0a1b2c3d-/)
    expect(tabs.list(CREW).map((t) => t.id)).toEqual([a])
    expect(tabs.list(FRONT).map((t) => t.id)).toEqual([b])
    expect(tabs.list('th_none')).toEqual([])
    expect(views.made.map((v) => v.loads[0])).toEqual([
      'https://docs.example.com/',
      'https://rotas.example.com/',
    ])
    expect(tabs.list(CREW)[0]).toMatchObject({
      threadId: CREW,
      url: 'https://docs.example.com/',
      private: false,
      sleeping: false,
      shown: false,
    })
  })

  it('awake counts the pages open in every chat, not the sleeping ones', () => {
    const { tabs } = setup()
    expect(tabs.awake()).toBe(0)
    const a = open(tabs, 'docs.example.com')
    open(tabs, 'rotas.example.com', { threadId: FRONT })
    expect(tabs.awake()).toBe(2)
    tabs.close(a)
    tabs.restore({ [CREW]: [{ url: 'https://docs.example.com/', title: 'Docs' }] })
    expect(tabs.awake()).toBe(1)
  })

  it("a change is pushed for its own chat only, with that chat's tabs", () => {
    const { tabs, events } = setup()
    open(tabs, 'docs.example.com')
    open(tabs, 'rotas.example.com', { threadId: FRONT })
    expect(events.map((e) => e.threadId)).toEqual([CREW, FRONT])
    expect(events[0]?.tabs.map((t) => t.url)).toEqual(['https://docs.example.com/'])
    expect(events[1]?.tabs.map((t) => t.url)).toEqual(['https://rotas.example.com/'])
  })

  it('a bad address opens nothing', () => {
    const { tabs, views, logs } = setup()
    for (const bad of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'hello',
      '',
      'ftp://example.com/x',
    ])
      expect(tabs.open({ threadId: CREW, url: bad })).toEqual({ code: 'invalid' })
    expect(views.made).toHaveLength(0)
    expect(tabs.list(CREW)).toEqual([])
    expect(logs.every((c) => c === 'browser_open_refused')).toBe(true)
  })

  it('navigate takes http(s) only; a bare host gets https://; an unknown tab is not_found', () => {
    const { tabs, views } = setup()
    const id = open(tabs, 'docs.example.com')
    expect(tabs.navigate(id, 'javascript:alert(1)')).toEqual({ code: 'invalid' })
    expect(tabs.navigate(id, 'data:text/html,hi')).toEqual({ code: 'invalid' })
    expect(tabs.navigate(id, 'rotas.example.com/week')).toBeNull()
    expect(views.made[0]?.loads).toEqual([
      'https://docs.example.com/',
      'https://rotas.example.com/week',
    ])
    expect(tabs.navigate('btab-0a1b2c3d-ffff', 'a.example.com')).toEqual({ code: 'not_found' })
  })

  it('back, forward, reload and stop reach the view; an unknown tab is not_found', () => {
    const { tabs, views } = setup()
    const id = open(tabs, 'docs.example.com')
    expect([tabs.back(id), tabs.forward(id), tabs.reload(id), tabs.stop(id)]).toEqual([
      null,
      null,
      null,
      null,
    ])
    expect(views.made[0]?.calls).toEqual(['back', 'forward', 'reload', 'stop'])
    expect(tabs.back('btab-0a1b2c3d-ffff')).toEqual({ code: 'not_found' })
  })

  it('the list follows the page: title, full address, loading and history state', () => {
    const { tabs, views, events } = setup()
    const id = open(tabs, 'docs.example.com')
    const v = views.made[0]
    if (!v) throw new Error('view')
    v.page = {
      url: 'https://docs.example.com/handbook?page=2#top',
      title: 'Crew handbook',
      loading: true,
      canGoBack: true,
      canGoForward: false,
    }
    v.changed()
    expect(tabs.list(CREW)).toEqual([
      expect.objectContaining({
        id,
        title: 'Crew handbook',
        url: 'https://docs.example.com/handbook?page=2#top', // the full URL, for the main view
        loading: true,
        canGoBack: true,
        canGoForward: false,
      }),
    ])
    expect(events[events.length - 1]?.tabs[0]?.title).toBe('Crew handbook')
  })
})

describe('switching chats hides, × closes', () => {
  it('show places the view; hide takes it away but the tab keeps running', () => {
    const { tabs, views } = setup()
    const id = open(tabs, 'docs.example.com')
    expect(tabs.show(id, R)).toBeNull()
    expect(views.made[0]?.placed).toEqual(R)
    expect(tabs.list(CREW)[0]?.shown).toBe(true)
    expect(tabs.hide(id)).toBeNull() // the chat switched: the strip unmounted
    expect(views.made[0]?.placed).toBeNull()
    expect(views.made[0]?.destroyed).toBe(false) // it keeps running
    expect(tabs.list(CREW)[0]).toMatchObject({ shown: false, sleeping: false })
  })

  it('one tab shows at a time; a main-frame navigation hides all', () => {
    const { tabs, views } = setup()
    const a = open(tabs, 'docs.example.com')
    const b = open(tabs, 'rotas.example.com')
    tabs.show(a, R)
    tabs.show(b, R)
    expect(views.made[0]?.placed).toBeNull()
    expect(views.made[1]?.placed).toEqual(R)
    expect(tabs.list(CREW).map((t) => t.shown)).toEqual([false, true])
    tabs.hideAll()
    expect(views.made.map((v) => v.placed)).toEqual([null, null])
    expect(views.made.some((v) => v.destroyed)).toBe(false)
  })

  it('a rect with no area, or outside the viewport, hides instead of showing', () => {
    const { tabs, views } = setup()
    const id = open(tabs, 'docs.example.com')
    tabs.show(id, R)
    tabs.show(id, { x: 0, y: 0, width: 0, height: 300 })
    expect(views.made[0]?.placed).toBeNull()
    tabs.show(id, R)
    tabs.show(id, { x: 5000, y: 0, width: 100, height: 100 })
    expect(views.made[0]?.placed).toBeNull()
    expect(tabs.list(CREW)[0]?.shown).toBe(false)
  })

  it("× closes a tab: its view is destroyed and it leaves the list; a normal tab's profile is not wiped", () => {
    const { tabs, views } = setup()
    const id = open(tabs, 'docs.example.com')
    tabs.show(id, R)
    expect(tabs.close(id)).toBeNull()
    expect(views.made[0]?.destroyed).toBe(true)
    expect(tabs.list(CREW)).toEqual([])
    expect(views.wiped).toEqual([])
    expect(tabs.close(id)).toEqual({ code: 'not_found' })
  })

  it('closing a Private tab wipes its partition, and only once its last tab has closed', () => {
    const { tabs, views } = setup()
    const id = open(tabs, 'docs.example.com', { private: true })
    const part = views.made[0]?.partition
    views.made[0]?.popup('https://pay.example.com/') // shares the opener's in-memory profile
    const pop = tabs.list(CREW)[1]?.id as string
    tabs.close(id)
    expect(views.wiped).toEqual([]) // the pop-up still uses it
    tabs.close(pop)
    expect(views.wiped).toEqual([part])
  })
})

describe('a pop-up is a tab of the same chat and profile', () => {
  it('window.open opens a new tab in the same chat, same profile, counted, not shown', () => {
    const { tabs, views } = setup()
    open(tabs, 'docs.example.com')
    views.made[0]?.popup('https://accounts.example.com/sign-in?from=docs')
    const list = tabs.list(CREW)
    expect(list).toHaveLength(2)
    expect(list[1]).toMatchObject({
      url: 'https://accounts.example.com/sign-in?from=docs',
      shown: false,
      private: false,
    })
    expect(views.made[1]?.partition).toBe(views.made[0]?.partition)
  })

  it('a pop-up that is not http(s), or past the cap, is dropped', () => {
    const { tabs, views, logs } = setup()
    open(tabs, 'docs.example.com')
    views.made[0]?.popup('javascript:alert(1)')
    views.made[0]?.popup('file:///etc/hosts')
    expect(tabs.list(CREW)).toHaveLength(1)
    expect(logs).toContain('browser_popup_dropped')
  })

  it("a Private tab's pop-up is Private too", () => {
    const { tabs, views } = setup()
    open(tabs, 'docs.example.com', { private: true })
    views.made[0]?.popup('https://pay.example.com/')
    expect(tabs.list(CREW).map((t) => t.private)).toEqual([true, true])
  })
})

describe('its own cap, least recently shown sleeps', () => {
  it('the 9th live tab puts the least recently shown hidden non-private tab to sleep, keeping its address and title', () => {
    const { tabs, views } = setup()
    const ids: string[] = []
    for (let i = 0; i < MAX_PERSON_TABS; i++) ids.push(open(tabs, site(i)))
    const first = views.made[0]
    if (first) first.page = { ...first.page, title: 'Site zero' }
    tabs.show(ids[1] as string, R) // 1 is shown; 0 is the least recently shown of the rest
    const ninth = open(tabs, site(8))
    const list = tabs.list(CREW)
    expect(list).toHaveLength(9)
    expect(list.filter((t) => t.sleeping).map((t) => t.id)).toEqual([ids[0]])
    expect(list[0]).toMatchObject({
      sleeping: true,
      url: 'https://site0.example.com/',
      title: 'Site zero',
      loading: false,
    })
    expect(views.made[0]?.destroyed).toBe(true)
    expect(list.find((t) => t.id === ninth)?.sleeping).toBe(false)
    expect(list.find((t) => t.id === ids[1])?.shown).toBe(true) // the shown one never sleeps
  })

  it('show wakes a sleeping tab at its address, and another sleeps for it', () => {
    const { tabs, views } = setup()
    const ids: string[] = []
    for (let i = 0; i <= MAX_PERSON_TABS; i++) ids.push(open(tabs, site(i))) // 0 sleeps
    const before = views.made.length
    expect(tabs.show(ids[0] as string, R)).toBeNull()
    expect(views.made).toHaveLength(before + 1)
    expect(views.made[before]?.loads).toEqual(['https://site0.example.com/'])
    expect(views.made[before]?.placed).toEqual(R)
    const sleeping = tabs.list(CREW).filter((t) => t.sleeping)
    expect(sleeping).toHaveLength(1)
    expect(sleeping[0]?.id).toBe(ids[1]) // the next least recently shown
    expect(tabs.list(CREW).filter((t) => !t.sleeping)).toHaveLength(MAX_PERSON_TABS)
  })

  it('at the cap with every other live tab Private, open and wake answer busy', () => {
    const { tabs } = setup()
    const ids: string[] = []
    for (let i = 0; i < MAX_PERSON_TABS; i++) ids.push(open(tabs, site(i), { private: true }))
    expect(tabs.open({ threadId: CREW, url: site(99) })).toEqual({ code: 'busy' })
    expect(tabs.list(CREW)).toHaveLength(MAX_PERSON_TABS)
    // the shown one never sleeps either
    tabs.close(ids[0] as string)
    open(tabs, site(50)) // a normal tab fits again
    tabs.show(tabs.list(CREW).find((t) => !t.private)?.id as string, R)
    expect(tabs.open({ threadId: CREW, url: site(98) })).toEqual({ code: 'busy' })
  })

  it('sleeping entries do not count toward the cap, across chats', () => {
    const { tabs } = setup()
    for (let i = 0; i < MAX_PERSON_TABS; i++)
      open(tabs, site(i), { threadId: i % 2 ? FRONT : CREW })
    open(tabs, site(20), { threadId: CREW })
    const live = [...tabs.list(CREW), ...tabs.list(FRONT)].filter((t) => !t.sleeping)
    expect(live).toHaveLength(MAX_PERSON_TABS)
  })

  it('the 21st entry in a chat answers busy; another chat is unaffected', () => {
    const { tabs } = setup()
    for (let i = 0; i < MAX_PERSON_ENTRIES_PER_CHAT; i++) open(tabs, site(i))
    expect(tabs.open({ threadId: CREW, url: site(100) })).toEqual({ code: 'busy' })
    expect(tabs.open({ threadId: FRONT, url: site(100) })).toEqual({
      id: expect.stringMatching(/^btab-/),
    })
  })

  it('idle tabs are never swept: nothing sleeps below the cap, however long they sit', () => {
    const { tabs } = setup()
    for (let i = 0; i < 5; i++) open(tabs, site(i))
    expect(tabs.list(CREW).every((t) => !t.sleeping)).toBe(true)
  })
})

describe('a crashed renderer shows Reload', () => {
  it('the tab stays, no longer live; Reload brings it back at its address', () => {
    const { tabs, views, logs } = setup()
    const id = open(tabs, 'docs.example.com')
    tabs.show(id, R)
    views.made[0]?.crash()
    expect(tabs.list(CREW)[0]).toMatchObject({ id, sleeping: true, shown: false, loading: false })
    expect(views.made[0]?.destroyed).toBe(true)
    expect(logs).toContain('browser_renderer_gone')
    expect(tabs.reload(id)).toBeNull()
    expect(views.made).toHaveLength(2)
    expect(views.made[1]?.loads).toEqual(['https://docs.example.com/'])
    expect(tabs.list(CREW)[0]?.sleeping).toBe(false)
  })

  it('a crashed Private tab keeps its profile for the reload and wipes it on close', () => {
    const { tabs, views } = setup()
    const id = open(tabs, 'docs.example.com', { private: true })
    views.made[0]?.crash()
    tabs.reload(id)
    expect(views.made[1]?.partition).toBe(views.made[0]?.partition)
    tabs.close(id)
    expect(views.wiped).toEqual([views.made[0]?.partition])
  })
})

describe('no log line carries a URL, a title or a chat', () => {
  it('every log line is a short event code', () => {
    const { tabs, views, logs } = setup()
    const secret = 'dana-priya-payroll.example.com/salaries?luis=1'
    const id = open(tabs, secret)
    tabs.open({ threadId: CREW, url: 'javascript:alert(1)' })
    tabs.navigate(id, 'file:///etc/passwd')
    if (views.made[0]) views.made[0].page = { ...views.made[0].page, title: 'Salaries 2027' }
    views.made[0]?.popup('javascript:alert(1)')
    views.made[0]?.crash()
    for (let i = 0; i < MAX_PERSON_TABS + 2; i++) tabs.open({ threadId: CREW, url: site(i) })
    expect(logs.length).toBeGreaterThan(0)
    for (const line of logs) {
      expect(line).toMatch(/^[a-z][a-z0-9_]{0,39}$/)
      expect(line).not.toMatch(/example|salar|dana|th_crew|https?/i)
    }
  })

  it('a failing logger never changes an answer', () => {
    const views = fakePersonViews()
    const tabs = createPersonTabs({
      views,
      placement: {
        viewport: () => ({ width: 1280, height: 800 }),
        zoom: () => 1,
        offset: () => ({ x: 0, y: 0 }),
      },
      log: () => {
        throw new Error('disk full')
      },
    })
    expect(tabs.open({ threadId: CREW, url: 'javascript:1' })).toEqual({ code: 'invalid' })
  })
})

describe('the app quits', () => {
  it('dispose closes every view and wipes every Private partition once', () => {
    const { tabs, views } = setup()
    open(tabs, 'docs.example.com')
    open(tabs, 'rotas.example.com', { private: true })
    open(tabs, 'schedule.example.com', { private: true })
    tabs.dispose()
    expect(views.made.every((v) => v.destroyed)).toBe(true)
    expect(views.wiped).toHaveLength(2)
    expect(tabs.list(CREW)).toEqual([])
  })
})

describe('restored tabs are sleeping entries', () => {
  const saved = savedFileFor(DANA, {
    [CREW]: Array.from({ length: 10 }, (_, i) => ({ url: `https://${site(i)}/`, title: `T${i}` })),
  })

  it('restored tabs count as entries but not as live views, and none loads until shown', async () => {
    const views = fakePersonViews()
    const tabs = await fakePersonTabsWithStore(views, fakeBrowserFiles(saved))
    expect(tabs.list(CREW)).toHaveLength(10)
    expect(tabs.list(CREW).every((t) => t.sleeping && !t.shown)).toBe(true)
    expect(views.made).toHaveLength(0) // more than MAX_PERSON_TABS entries, no live view
    const id = tabs.list(CREW)[9]!.id
    expect(tabs.show(id, R)).toBeNull()
    expect(views.made).toHaveLength(1)
    expect(views.made[0]!.loads).toEqual([`https://${site(9)}/`])
  })

  it('Reload and navigate wake a restored tab', async () => {
    const views = fakePersonViews()
    const tabs = await fakePersonTabsWithStore(views, fakeBrowserFiles(saved))
    const [a, b] = tabs.list(CREW)
    tabs.reload(a!.id)
    tabs.navigate(b!.id, 'new.example.com')
    expect(views.made.map((v) => v.loads)).toEqual([
      [`https://${site(0)}/`],
      ['https://new.example.com/'],
    ])
  })

  it('restored entries count toward the chat’s entry cap', async () => {
    const tabs = await fakePersonTabsWithStore(fakePersonViews(), fakeBrowserFiles(saved))
    for (let i = 0; i < MAX_PERSON_ENTRIES_PER_CHAT - 10; i++) open(tabs, `extra${i}.example.com`)
    expect(tabs.open({ threadId: CREW, url: 'one-more.example.com' })).toEqual({ code: 'busy' })
  })
})

describe('a pop-up only takes a free slot', () => {
  it('at the cap a pop-up is refused, and no other tab sleeps', () => {
    const { tabs, views, logs } = setup()
    const first = open(tabs, site(0), { threadId: FRONT })
    for (let i = 1; i < MAX_PERSON_TABS; i++) open(tabs, site(i), { threadId: FRONT })
    expect(tabs.list(FRONT).every((t) => !t.sleeping)).toBe(true)
    views.made[MAX_PERSON_TABS - 1]?.popup('https://pay.example.com/')
    expect(tabs.list(FRONT)).toHaveLength(MAX_PERSON_TABS)
    expect(tabs.list(FRONT).every((t) => !t.sleeping)).toBe(true)
    expect(tabs.list(FRONT)[0]?.id).toBe(first)
    expect(logs).toContain('browser_popup_dropped')
  })

  it('with a free slot a pop-up opens', () => {
    const { tabs, views } = setup()
    open(tabs, site(0))
    views.made[0]?.popup('https://pay.example.com/')
    expect(tabs.list(CREW)).toHaveLength(2)
  })

  it('a flood of refused pop-ups logs once per window', () => {
    let t = 0
    const views = fakePersonViews()
    const logs: string[] = []
    const tabs = createPersonTabs({
      views,
      placement: {
        viewport: () => ({ width: 1280, height: 800 }),
        zoom: () => 1,
        offset: () => ({ x: 0, y: 0 }),
      },
      now: () => t,
      log: (c) => void logs.push(c),
    })
    const r = tabs.open({ threadId: CREW, url: site(0) })
    expect('code' in r).toBe(false)
    for (let i = 0; i < 20; i++) views.made[0]?.popup('javascript:alert(1)')
    expect(logs.filter((c) => c === 'browser_popup_dropped')).toHaveLength(1)
    t = 60_000
    views.made[0]?.popup('javascript:alert(1)')
    expect(logs.filter((c) => c === 'browser_popup_dropped')).toHaveLength(2)
  })
})

describe('a crashed tab stays down until Reload', () => {
  it('show does not wake a crashed tab; Reload does, once', () => {
    const { tabs, views } = setup()
    const id = open(tabs, 'docs.example.com')
    tabs.show(id, R)
    views.made[0]?.crash()
    expect(tabs.show(id, R)).toBeNull()
    expect(tabs.show(id, R)).toBeNull()
    expect(views.made).toHaveLength(1)
    expect(tabs.list(CREW)[0]).toMatchObject({ sleeping: true, shown: false })
    expect(tabs.reload(id)).toBeNull()
    expect(views.made).toHaveLength(2)
    expect(tabs.show(id, R)).toBeNull()
    expect(views.made[1]?.placed).toEqual(R)
  })

  it('a new address on a crashed tab waits for Reload', () => {
    const { tabs, views } = setup()
    const id = open(tabs, 'docs.example.com')
    views.made[0]?.crash()
    expect(tabs.navigate(id, 'rotas.example.com')).toBeNull()
    expect(views.made).toHaveLength(1)
    tabs.reload(id)
    expect(views.made[1]?.loads).toEqual(['https://rotas.example.com/'])
  })

  it('a sleeping (not crashed) tab still wakes on show', () => {
    const { tabs, views } = setup()
    const first = open(tabs, site(0))
    for (let i = 1; i <= MAX_PERSON_TABS; i++) open(tabs, site(i))
    expect(tabs.list(CREW).find((t) => t.id === first)?.sleeping).toBe(true)
    expect(tabs.show(first, R)).toBeNull()
    expect(tabs.list(CREW).find((t) => t.id === first)?.sleeping).toBe(false)
    expect(views.made.length).toBeGreaterThan(MAX_PERSON_TABS)
  })
})

describe('a view that fails to start leaves no entry', () => {
  it('open answers busy and lists nothing; the next open works', () => {
    const { tabs, views, logs } = setup()
    views.failNext = true
    expect(tabs.open({ threadId: CREW, url: site(0) })).toEqual({ code: 'busy' })
    expect(tabs.list(CREW)).toEqual([])
    expect(logs).toContain('browser_view_failed')
    expect('id' in tabs.open({ threadId: CREW, url: site(1) })).toBe(true)
    expect(tabs.list(CREW)).toHaveLength(1)
  })

  it('a failed wake leaves the tab asleep, not thrown', () => {
    const { tabs, views } = setup()
    const id = open(tabs, site(0))
    views.made[0]?.crash()
    views.failNext = true
    expect(tabs.reload(id)).toEqual({ code: 'busy' })
    expect(tabs.list(CREW)[0]?.sleeping).toBe(true)
  })
})

describe('the "Saved to Downloads" note', () => {
  it('a saved download is pushed as the file name and a time, nothing else (no path)', () => {
    const { tabs, views, events } = setup()
    const id = open(tabs, 'docs.example.com')
    expect(tabs.list(CREW)[0]).not.toHaveProperty('download')
    views.made[0]?.download('rota-dana.pdf')
    const note = tabs.list(CREW).find((t) => t.id === id)?.download
    expect(Object.keys(note ?? {}).sort()).toEqual(['at', 'name'])
    expect(note?.name).toBe('rota-dana.pdf')
    expect(typeof note?.at).toBe('number')
    expect(JSON.stringify(events.at(-1))).not.toMatch(/Users|Downloads/)
    expect(events.at(-1)?.tabs[0]?.download?.name).toBe('rota-dana.pdf')
  })
})
