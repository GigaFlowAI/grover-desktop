import { CDP_ALLOWED } from '../../tabs/cdp'
import { TabDriver } from '../../tabs/driver'
import { FakePane } from '../../tabs/fake-pane'
import { SESSION, viewRig } from './testing'

// the person's own pointer, keys and text on a view page
// (the live view's "take over") are CDP `Input.*` events on that page: a pointer's 0–1 fractions
// land on the page's own viewport, nothing else is sent, and only a view page takes them.

const driver = async () => {
  const pane = new FakePane({ tabId: 't', partition: 'grover-tab-x', downloadsDir: '/d' })
  pane.dbg.answers.set('Page.getLayoutMetrics', () => ({
    cssVisualViewport: { clientWidth: 1000, clientHeight: 600 },
  }))
  const d = new TabDriver(pane, pane.cdp)
  d.attach()
  await d.enable()
  pane.dbg.sent.length = 0
  return { d, sent: pane.dbg.sent }
}

describe('view input', () => {
  it('a pointer lands at its fraction of the page’s viewport', async () => {
    const { d, sent } = await driver()
    await d.input({
      kind: 'pointer',
      action: 'down',
      x: 0.5,
      y: 0.25,
      button: 'left',
      deltaX: 0,
      deltaY: 0,
    })
    await d.input({
      kind: 'pointer',
      action: 'move',
      x: 1,
      y: 1,
      button: 'left',
      deltaX: 0,
      deltaY: 0,
    })
    await d.input({
      kind: 'pointer',
      action: 'wheel',
      x: 0,
      y: 0,
      button: 'left',
      deltaX: 0,
      deltaY: 120,
    })
    const mouse = sent.filter((s) => s.method === 'Input.dispatchMouseEvent').map((s) => s.params)
    expect(mouse).toEqual([
      { type: 'mousePressed', x: 500, y: 150, button: 'left', clickCount: 1 },
      { type: 'mouseMoved', x: 1000, y: 600, button: 'none' },
      { type: 'mouseWheel', x: 0, y: 0, deltaX: 0, deltaY: 120 },
    ])
  })

  it('keys keep their modifiers; text is inserted as typed', async () => {
    const { d, sent } = await driver()
    await d.input({ kind: 'key', action: 'down', key: 'a', code: 'KeyA', modifiers: [] })
    await d.input({ kind: 'key', action: 'down', key: 'a', code: 'KeyA', modifiers: ['meta'] })
    await d.input({ kind: 'key', action: 'up', key: 'Enter', code: 'Enter', modifiers: ['shift'] })
    await d.input({ kind: 'text', text: 'hello' })
    expect(sent.map((s) => s.params)).toEqual([
      { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 0, text: 'a' },
      { type: 'rawKeyDown', key: 'a', code: 'KeyA', modifiers: 4 },
      { type: 'keyUp', key: 'Enter', code: 'Enter', modifiers: 8 },
      { text: 'hello' },
    ])
  })

  it('input sends nothing outside the CDP allowlist', async () => {
    const { d, sent } = await driver()
    await d.input({
      kind: 'pointer',
      action: 'up',
      x: 0,
      y: 0,
      button: 'right',
      deltaX: 0,
      deltaY: 0,
    })
    expect(sent.map((s) => s.method).filter((m) => !CDP_ALLOWED.has(m))).toEqual([])
  })

  it('view_input reaches the view page through the tabs port', async () => {
    const v = viewRig()
    const page = await v.page()
    const input = { kind: 'text', text: 'rooms' } as const
    expect(await v.call('view_input', { session: SESSION, page, input })).toEqual({
      ok: true,
      value: { ok: true },
    })
    expect(v.tabs.viewInputs).toEqual([{ tab: page, event: input }])
  })
})
