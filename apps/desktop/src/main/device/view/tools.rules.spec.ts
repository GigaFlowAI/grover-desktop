import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { VIEW_ANSWERS, VIEW_METHODS, type ViewMethod } from '@grover/device-protocol'
import { toolsList } from '../../../contracts/device'
import { rig, type Rig } from '../testing'
import { DOCS, FIXTURES, FORM, SESSION, readFixture, viewManifest, viewRig } from './testing'

// the view host's methods. The handler answers every
// call of the protocol's 1.3 fixtures with an answer of the fixture's shape (the cloud's fake
// device plays the same fixtures); the methods are held: never in `tools/list`.

const fileOf = (m: ViewMethod): string => m.replace('view_', 'view-').replace(/_/g, '-')
const callOf = (m: ViewMethod) =>
  (
    readFixture(`down/rpc-${fileOf(m)}.json`)['message'] as {
      params: { name: string; arguments: Record<string, unknown> }
    }
  ).params
const answerOf = (m: ViewMethod): Record<string, unknown> => {
  const r = (
    readFixture(`up/grover-desktop/rpc-${fileOf(m)}-answer.json`)['message'] as {
      result: { content: { text: string }[] }
    }
  ).result
  return JSON.parse(r.content[0]?.text ?? '{}') as Record<string, unknown>
}

let r: Rig | undefined
afterEach(async () => {
  await r?.close()
  r = undefined
})

describe('the view host’s methods', () => {
  it('the fixtures cover every method, one call and one answer each', () => {
    const down = readdirSync(join(FIXTURES, 'down')).filter((f) => f.startsWith('rpc-view-'))
    expect(down).toHaveLength(VIEW_METHODS.length)
  })

  it('each fixture call is answered strictly, in the fixture answer’s shape', async () => {
    const v = viewRig({ [DOCS]: FORM }) // the plan types into the docs page's Search box
    let page = ''
    let hash = ''
    // The fixtures run in the port's order; their page id and plan hash are this host's own.
    const order: ViewMethod[] = [
      'view_session_open',
      'view_page_open',
      'view_pages',
      'view_navigate',
      'view_snapshot',
      'view_act_plan',
      'view_input',
      'view_profile_state',
      'view_page_close',
      'view_sessions',
      'view_session_close',
    ]
    expect([...order].sort()).toEqual([...VIEW_METHODS].sort())
    for (const m of order) {
      const args = { ...callOf(m).arguments }
      if ('page' in args) args['page'] = page
      if (m === 'view_act_plan') args['snapshot'] = hash
      expect(callOf(m).name).toBe(m)
      const raw = await v.host.call(m, args)
      const text = raw.content[0]?.text ?? ''
      expect([m, raw.isError ?? false]).toEqual([m, false])
      const parsed = VIEW_ANSWERS[m].safeParse(JSON.parse(text))
      expect([m, parsed.error]).toEqual([m, undefined])
      expect(Object.keys(parsed.data as object).sort()).toEqual(Object.keys(answerOf(m)).sort())
      if (m === 'view_page_open') page = (parsed.data as { id: string }).id
      if (m === 'view_snapshot') hash = (parsed.data as { hash: string }).hash
    }
  })

  it('a call with bad arguments is `invalid`; a session nobody opened is `no_pane`', async () => {
    const v = viewRig()
    expect(await v.call('view_pages', { session: 'short' })).toEqual({ ok: false, code: 'invalid' })
    expect(await v.call('view_pages', { session: SESSION })).toEqual({ ok: false, code: 'no_pane' })
  })

  it('no view method is ever in tools/list (held: no allow-list can name one)', () => {
    const listed = toolsList().map((t) => t.name)
    for (const m of VIEW_METHODS) expect(listed).not.toContain(m)
  })

  it('through the socket, a view call runs only when the manifest has browser.view', async () => {
    r = await rig({ manifest: () => viewManifest() })
    await r.pair()
    const out = await r.socket.call('tools/call', {
      name: 'view_session_open',
      arguments: callOf('view_session_open').arguments,
    })
    expect(out.kind).toBe('answer')
    const result = (out as unknown as { message: { result: { content: { text: string }[] } } })
      .message.result
    expect(JSON.parse(result.content[0]?.text ?? '{}')).toEqual({ session: SESSION })
    // a view call is no work-tab step.
    expect(r.socket.notifications.filter((n) => n.method === 'notifications/grover/step')).toEqual(
      [],
    )
    await r.close()
    r = await rig() // a desktop whose manifest has no browser.view
    await r.pair()
    const refused = await r.socket.call('tools/call', {
      name: 'view_session_open',
      arguments: callOf('view_session_open').arguments,
    })
    expect(refused).toMatchObject({ kind: 'answer', message: { error: { code: -32601 } } })
  })
})

describe('view pages and work tabs are kept apart', () => {
  const text = (out: unknown): Record<string, unknown> =>
    JSON.parse(
      (out as { message: { result: { content: { text: string }[] } } }).message.result.content[0]
        ?.text ?? '{}',
    ) as Record<string, unknown>

  it('the work-tab tools never list or reach a view page, and it sends no tab notice', async () => {
    r = await rig({ manifest: () => viewManifest() })
    await r.pair()
    await r.socket.call('tools/call', {
      name: 'view_session_open',
      arguments: callOf('view_session_open').arguments,
    })
    const opened = text(
      await r.socket.call('tools/call', {
        name: 'view_page_open',
        arguments: { session: SESSION, url: 'https://shop.example/cart' },
      }),
    )
    const page = opened['id'] as string
    expect(page).toBeTruthy()
    const listed = await r.socket.call('tools/call', { name: 'tab_list', arguments: {} })
    expect(listed.kind).toBe('answer')
    expect(JSON.stringify(listed)).not.toContain(`"${page}"`)
    const snap = await r.socket.call('tools/call', { name: 'snapshot', arguments: { tab: page } })
    expect(JSON.stringify(snap)).toContain('not_found')
    expect(
      r.socket.notifications.filter(
        (n) => n.method === 'notifications/grover/tab' || n.method === 'notifications/grover/step',
      ),
    ).toEqual([])
  })

  it('a view method never reaches a work tab (`no_page`)', async () => {
    const v = viewRig()
    await v.page()
    const work = await v.tabs.open({ title: 'Work', url: 'https://example.com/' })
    if (!work.ok) throw new Error('open')
    expect(await v.call('view_snapshot', { session: SESSION, page: work.id })).toEqual({
      ok: false,
      code: 'no_page',
    })
    expect(
      await v.call('view_input', {
        session: SESSION,
        page: work.id,
        input: { kind: 'text', text: 'x' },
      }),
    ).toEqual({ ok: false, code: 'no_page' })
    expect(v.tabs.viewInputs).toEqual([])
  })
})
