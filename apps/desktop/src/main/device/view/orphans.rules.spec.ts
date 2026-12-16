import { TAB_IDLE_MS } from '../../../contracts/tabs'
import { SESSION, SITE, viewRig } from './testing'

// no view page outlives its session. Closing a session closes
// its pages (a session already gone is no error); a session that hears no call for 30 minutes closes
// itself; a page that closes on its own leaves its session.

describe('orphans', () => {
  it('closing a session closes its pages; closing it again is fine', async () => {
    const v = viewRig()
    await v.page()
    await v.call('view_page_open', { session: SESSION, url: SITE })
    expect(await v.tabs.list()).toHaveLength(2)
    expect(await v.call('view_session_close', { session: SESSION })).toEqual({
      ok: true,
      value: { ok: true },
    })
    expect(await v.tabs.list()).toEqual([])
    expect(await v.call('view_session_close', { session: SESSION })).toEqual({
      ok: true,
      value: { ok: true },
    })
    expect(await v.call('view_sessions', {})).toEqual({ ok: true, value: { sessions: [] } })
  })

  it('a session idle for 30 minutes closes itself and its pages; a call keeps it', async () => {
    const v = viewRig()
    const page = await v.page()
    v.clock += TAB_IDLE_MS - 1
    await v.call('view_snapshot', { session: SESSION, page }) // a call: the 30 minutes restart
    v.clock += TAB_IDLE_MS - 1
    await v.host.sweepIdle()
    expect(await v.tabs.list()).toHaveLength(1)
    v.clock += 1
    await v.host.sweepIdle()
    expect(await v.tabs.list()).toEqual([])
    expect(await v.call('view_pages', { session: SESSION })).toEqual({ ok: false, code: 'no_pane' })
  })

  it('a page that goes on its own (a crash) leaves its session; its id answers `no_page`', async () => {
    const v = viewRig()
    const page = await v.page()
    v.tabs.fail(page, 'pane_crashed')
    expect(v.host.isViewTab(page)).toBe(true) // still never a work tab
    expect(await v.call('view_pages', { session: SESSION })).toEqual({
      ok: true,
      value: { pages: [] },
    })
    expect(await v.call('view_snapshot', { session: SESSION, page })).toEqual({
      ok: false,
      code: 'no_page',
    })
  })
})
