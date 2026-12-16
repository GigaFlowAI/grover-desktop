import { VIEW_SNAPSHOT_LIMITS } from '@grover/device-protocol'
import { SESSION, SITE, viewRig } from './testing'
import { snapshotHash, toViewSnapshot, viewLine } from './snapshot'

// a view page's snapshot keeps every secret out (a masked
// field has no value; a protected textbox is a `password`), and a plan runs only against the page
// it was made from: a changed page or a missing ref is `stale_ref` with no input sent, a password,
// one-time-code or card field is `masked_field`, and the first failure stops the plan.

describe('the snapshot', () => {
  it('lines carry ref, role, name and value; secrets carry none', () => {
    expect(viewLine('- textbox "Search" value="rooms" [ref=e2]', 0)).toEqual({
      ref: 'e2',
      role: 'textbox',
      name: 'Search',
      value: 'rooms',
    })
    expect(viewLine('- textbox "Password" value="•••" [ref=e3]', 1)).toEqual({
      ref: 'e3',
      role: 'password',
      name: 'Password',
    })
    expect(viewLine('- textbox "Code" value="•••" protected [ref=e4]', 2)).toEqual({
      ref: 'e4',
      role: 'password',
      name: 'Code',
    })
    expect(viewLine('- textbox "Card number" value="4242" [ref=e5]', 3)).toMatchObject({
      role: 'password',
    })
    expect(viewLine('- textbox "Card number" value="4242" [ref=e5]', 3)).not.toHaveProperty('value')
    // A heading has no element: its ref is one no act can use.
    expect(viewLine('- heading "Example"', 4)?.ref).toBe('e900004')
  })

  it('at most 300 lines and 20 KB', () => {
    const many = Array.from({ length: 400 }, (_, i) => `- button "B${i}" [ref=e${i + 1}]`)
    expect(toViewSnapshot({ url: SITE, title: 't', lines: many }).lines).toHaveLength(
      VIEW_SNAPSHOT_LIMITS.lines,
    )
    const long = Array.from({ length: 100 }, (_, i) => `- link "${'x'.repeat(400)}" [ref=e${i}]`)
    const s = toViewSnapshot({ url: SITE, title: 't', lines: long })
    expect(Buffer.byteLength(JSON.stringify(s.lines))).toBeLessThanOrEqual(
      VIEW_SNAPSHOT_LIMITS.textBytes + s.lines.length + 2,
    )
    expect(s.lines.length).toBeLessThan(100)
  })

  it('the hash binds the address and the lines', () => {
    const lines = [{ ref: 'e1', role: 'button', name: 'Go' }]
    expect(snapshotHash(SITE, lines)).toMatch(/^[0-9a-f]{64}$/)
    expect(snapshotHash(SITE, lines)).not.toBe(snapshotHash('https://example.org/', lines))
    expect(snapshotHash(SITE, lines)).not.toBe(snapshotHash(SITE, [{ ...lines[0]!, name: 'No' }]))
  })
})

describe('act plans', () => {
  const ready = async () => {
    const v = viewRig()
    const page = await v.page()
    const s = await v.call('view_snapshot', { session: SESSION, page })
    if (!s.ok) throw new Error('snapshot')
    return { v, page, hash: s.value.hash }
  }

  it('a plan runs in order and answers how many acts ran and the page after', async () => {
    const { v, page, hash } = await ready()
    const r = await v.call('view_act_plan', {
      session: SESSION,
      page,
      snapshot: hash,
      acts: [
        { kind: 'type', ref: 'e2', text: 'rooms' },
        { kind: 'click', ref: 'e5' },
        { kind: 'press', key: 'Enter' },
      ],
    })
    expect(r.ok && r.value.done).toBe(3)
    expect(r.ok && r.value.snapshot.url).toBe(SITE)
    expect(v.tabs.inputs.map((i) => i.action.type)).toEqual(['type', 'click', 'press'])
  })

  it('a page that changed since the plan is `stale_ref`, and nothing is sent', async () => {
    const { v, page } = await ready()
    const r = await v.call('view_act_plan', {
      session: SESSION,
      page,
      snapshot: 'not-this-page',
      acts: [{ kind: 'click', ref: 'e5' }],
    })
    expect(r).toEqual({ ok: false, code: 'stale_ref' })
    expect(v.tabs.inputs).toEqual([])
  })

  it('a ref not on the page (or a heading’s) is `stale_ref`, before anything is sent', async () => {
    const { v, page, hash } = await ready()
    for (const ref of ['e77', 'e900000']) {
      const r = await v.call('view_act_plan', {
        session: SESSION,
        page,
        snapshot: hash,
        acts: [
          { kind: 'click', ref: 'e5' },
          { kind: 'click', ref },
        ],
      })
      expect(r).toEqual({ ok: false, code: 'stale_ref' })
    }
    expect(v.tabs.inputs).toEqual([])
  })

  it('typing into a password or protected field is `masked_field`; nothing is sent', async () => {
    const { v, page, hash } = await ready()
    for (const ref of ['e3', 'e4']) {
      const r = await v.call('view_act_plan', {
        session: SESSION,
        page,
        snapshot: hash,
        acts: [
          { kind: 'type', ref: 'e2', text: 'rooms' },
          { kind: 'type', ref, text: 'secret' },
        ],
      })
      expect(r).toEqual({ ok: false, code: 'masked_field' })
    }
    expect(v.tabs.inputs).toEqual([])
  })

  it('the first failing act stops the plan', async () => {
    const { v, page, hash } = await ready()
    const act = v.tabs.act.bind(v.tabs)
    let n = 0
    // The second act times out on the page.
    ;(v.tabs as { act: typeof act }).act = (id, a) =>
      ++n === 2 ? Promise.resolve({ ok: false, code: 'timeout' }) : act(id, a)
    const r = await v.call('view_act_plan', {
      session: SESSION,
      page,
      snapshot: hash,
      acts: [
        { kind: 'type', ref: 'e2', text: 'rooms' },
        { kind: 'press', key: 'Enter' },
        { kind: 'click', ref: 'e5' },
      ],
    })
    expect(r).toEqual({ ok: false, code: 'timeout' })
    expect(n).toBe(2)
    expect(v.tabs.inputs.map((i) => i.action.type)).toEqual(['type'])
  })
})
