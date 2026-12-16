import { APP_PARTITION, HOST_PARTITION, isTabPartition } from '../../tabs/partitions'
import { SESSION, SITE, viewRig } from './testing'

// a `me` session uses the person's own sign-ins on
// this computer (the work tabs' `persist:grover-tabs-me`) and never gives them out or takes any in;
// an `ephemeral` session is one in-memory partition its pages share, wiped when it closes, whose
// cookies the cloud may read and set. No view page ever uses the app's own partition.

describe('partitions', () => {
  it('`me` pages use the person’s partition; never the app’s', async () => {
    const v = viewRig()
    const page = await v.page('me')
    expect(v.tabs.opened.get(page)?.partition).toBe(HOST_PARTITION)
    expect(v.tabs.opened.get(page)?.partition).not.toBe(APP_PARTITION)
  })

  it('an `ephemeral` session’s pages share one in-memory partition, wiped on close', async () => {
    const v = viewRig()
    const first = await v.page('ephemeral')
    const second = await v.call('view_page_open', { session: SESSION, url: SITE })
    if (!second.ok) throw new Error('open')
    const p = v.tabs.opened.get(first)?.partition ?? ''
    expect(p).toMatch(/^grover-tab-/)
    expect(p.startsWith('persist:')).toBe(false)
    expect(isTabPartition(p)).toBe(true)
    expect(v.tabs.opened.get(second.value.id)?.partition).toBe(p)
    await v.call('view_profile_state', {
      session: SESSION,
      site: 'example.com',
      state: { site: 'example.com', cookies: { sid: 'a' } },
    })
    expect(v.cookies.jars.has(p)).toBe(true)
    await v.call('view_session_close', { session: SESSION })
    expect(v.cookies.jars.has(p)).toBe(false)
  })
})

describe('profile state', () => {
  it('`me` answers no cookies and takes none in', async () => {
    const v = viewRig()
    await v.page('me')
    const r = await v.call('view_profile_state', {
      session: SESSION,
      site: 'example.com',
      state: { site: 'example.com', cookies: { sid: 'planted' } },
    })
    expect(r).toEqual({ ok: true, value: { site: 'example.com', cookies: {} } })
    expect(v.cookies.jars.size).toBe(0)
  })

  it('`ephemeral` sets the site’s cookies and reads them back', async () => {
    const v = viewRig()
    await v.page('ephemeral')
    await v.call('view_profile_state', {
      session: SESSION,
      site: 'example.com',
      state: { site: 'example.com', cookies: { sid: 'a', lang: 'en' } },
    })
    expect(await v.call('view_profile_state', { session: SESSION, site: 'example.com' })).toEqual({
      ok: true,
      value: { site: 'example.com', cookies: { sid: 'a', lang: 'en' } },
    })
    expect(await v.call('view_profile_state', { session: SESSION, site: 'other.example' })).toEqual(
      { ok: true, value: { site: 'other.example', cookies: {} } },
    )
  })
})
