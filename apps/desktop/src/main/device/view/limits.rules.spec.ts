import { VIEW_PAGES_MAX } from '@grover/device-protocol'
import { MAX_LIVE_TABS } from '../../../contracts/tabs'
import { BLOCKED, SESSION, SITE, viewRig } from './testing'

// a session holds at most 4 pages (`too_many_pages`), and
// the device's 8 live views are shared with the agent's work tabs (`busy`).

const open = { profile: 'ephemeral', viewport: { width: 1280, height: 800 }, blocked: BLOCKED }

describe('view limits', () => {
  it('the fifth page of a session is `too_many_pages`; closing one makes room', async () => {
    const v = viewRig()
    const first = await v.page()
    for (let i = 1; i < VIEW_PAGES_MAX; i++)
      expect((await v.call('view_page_open', { session: SESSION, url: SITE })).ok).toBe(true)
    expect(await v.call('view_page_open', { session: SESSION, url: SITE })).toEqual({
      ok: false,
      code: 'too_many_pages',
    })
    await v.call('view_page_close', { session: SESSION, page: first })
    expect((await v.call('view_page_open', { session: SESSION, url: SITE })).ok).toBe(true)
  })

  it('with 8 live views (work tabs count) a new session or page is `busy`', async () => {
    const v = viewRig()
    await v.page()
    for (let i = 1; i < MAX_LIVE_TABS; i++) await v.tabs.open({ title: 'Work', url: SITE })
    expect(await v.call('view_page_open', { session: SESSION, url: SITE })).toEqual({
      ok: false,
      code: 'busy',
    })
    expect(await v.call('view_session_open', { ...open, session: 'second-session' })).toEqual({
      ok: false,
      code: 'busy',
    })
    // A session already open answers again without a view of its own.
    expect(await v.call('view_session_open', { ...open, session: SESSION })).toEqual({
      ok: true,
      value: { session: SESSION },
    })
  })
})
