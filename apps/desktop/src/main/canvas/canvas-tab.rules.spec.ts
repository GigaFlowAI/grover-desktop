import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BRIDGE_CHANNELS, BRIDGE_EVENTS, type CanvasSent } from '../../contracts/bridge'
import type { IpcSender } from '../../contracts/ipc'
import { fakeBridgeHost, fakeCanvasViews } from '../../fakes'
import { APP_PARTITION, HOST_PARTITION } from '../tabs/partitions'
import { SEND_PER_MINUTE, canvasAck, sendLimit } from '../../contracts/canvas-protocol'
import { createCanvasTab, isCanvasPartition, type CanvasSender } from './canvas-tab'

// the canvas tab, its own kind of tab: one at a time,
// its own in-memory partition, only its chat's keyed canvas address, and a send path that is this
// tab's top frame only, 1–280 characters, at most 1 a second and 20 a minute.
const O = 'https://app.example.test'
const T = 'th_crew1'
const url = (n: number, t = T) => `${O}/api/v1/canvas/${t}/v/${n}?k=key${n}`
const R = { x: 600, y: 40, width: 600, height: 700 }
/** a v1 `send` message, as the shim makes it. */
let seq = 0
const send = (words: unknown, o: Record<string, unknown> = {}) => ({
  grover: 'canvas',
  v: 1,
  kind: 'send',
  id: `k${++seq}`,
  words,
  ...o,
})
const acked = (a: unknown): boolean | null => (a === null ? null : (a as { ok: boolean }).ok)

function rig(viewport = { width: 1280, height: 800 }) {
  const views = fakeCanvasViews()
  let now = 0
  let uuid = 0
  const log: string[] = []
  const tab = createCanvasTab({
    origin: O,
    views,
    placement: { viewport: () => viewport, zoom: () => 1.25, offset: () => ({ x: 0, y: 28 }) },
    now: () => now,
    uuid: () => `0000000${++uuid}-0000-4000-8000-000000000000`,
    log: (e) => void log.push(e),
  })
  const sent: CanvasSent[] = []
  tab.onSend((s) => void sent.push(s))
  const page = (n = 1): CanvasSender => ({
    contentsId: views.made[views.made.length - 1]?.contentsId ?? -1,
    isMainFrame: true,
    url: url(n),
  })
  return { tab, views, sent, log, page, at: (ms: number) => void (now = ms) }
}

describe('canvas@1 opens one canvas tab, its own kind', () => {
  it('open loads the keyed URL in a new in-memory partition, never the app’s or me', () => {
    const r = rig()
    expect(r.tab.open({ threadId: T, url: url(1) })).toBeNull()
    const v = r.views.made[0]!
    expect(v.loads).toEqual([url(1)])
    expect(isCanvasPartition(v.partition)).toBe(true)
    expect(v.partition).not.toMatch(/^persist:/)
    expect([APP_PARTITION, HOST_PARTITION]).not.toContain(v.partition)
    expect(r.tab.current()).toBe(T)
  })

  it('a newer version of the same chat reloads the same tab', () => {
    const r = rig()
    r.tab.open({ threadId: T, url: url(1) })
    r.tab.open({ threadId: T, url: url(2) })
    expect(r.views.made).toHaveLength(1)
    expect(r.views.made[0]!.loads).toEqual([url(1), url(2)])
  })

  it('another chat replaces the tab: the old one is destroyed, the new one has its own partition', () => {
    const r = rig()
    r.tab.open({ threadId: T, url: url(1) })
    r.tab.open({ threadId: 'th_other', url: url(1, 'th_other') })
    const [a, b] = r.views.made
    expect(a!.destroyed).toBe(true)
    expect(b!.destroyed).toBe(false)
    expect(b!.partition).not.toBe(a!.partition)
    expect(r.tab.current()).toBe('th_other')
  })

  it('back to a chat, its tab reuses that chat’s own partition (no session per visit)', () => {
    const r = rig()
    r.tab.open({ threadId: T, url: url(1) })
    r.tab.open({ threadId: 'th_other', url: url(1, 'th_other') })
    r.tab.open({ threadId: T, url: url(1) })
    const [a, b, c] = r.views.made
    expect(c!.partition).toBe(a!.partition)
    expect(c!.partition).not.toBe(b!.partition)
  })

  it('a canvas page whose renderer dies closes the tab, not left blank', () => {
    const r = rig()
    r.tab.open({ threadId: T, url: url(1) })
    const a = r.views.made[0]!
    a.crash()
    expect(a.destroyed).toBe(true)
    expect(r.tab.current()).toBeNull()
    expect(r.log).toContain('canvas_gone')
    r.tab.open({ threadId: T, url: url(2) })
    a.crash() // the old view's late death leaves the new tab alone
    expect(r.tab.current()).toBe(T)
    expect(r.views.made[1]!.destroyed).toBe(false)
  })

  it('a URL that is not this chat’s canvas is refused and opens nothing', () => {
    const r = rig()
    for (const bad of [
      'https://evil.test/',
      url(1, 'th_other'),
      `${O}/api/v1/threads`,
      `${O}/api/v1/canvas/${T}/v/1`,
      'data:text/html,<p>x</p>',
    ])
      expect(r.tab.open({ threadId: T, url: bad })).toEqual({ code: 'invalid' })
    expect(r.views.made).toHaveLength(0)
    expect(r.log).toContain('canvas_open_refused')
  })

  it('show places it at the main view’s zoom and offset; hide and an off-screen rect take it away', () => {
    const r = rig()
    expect(r.tab.show(R)).toEqual({ code: 'not_found' })
    r.tab.open({ threadId: T, url: url(1) })
    r.tab.show(R)
    expect(r.views.made[0]!.placed).toEqual({ x: 750, y: 78, width: 750, height: 875 })
    r.tab.hide()
    expect(r.views.made[0]!.placed).toBeNull()
    r.tab.show(R)
    r.tab.show({ x: 5000, y: 0, width: 10, height: 10 })
    expect(r.views.made[0]!.placed).toBeNull()
  })

  it('close destroys it; nothing is left to show', () => {
    const r = rig()
    r.tab.open({ threadId: T, url: url(1) })
    r.tab.show(R)
    r.tab.close()
    expect(r.views.made[0]).toMatchObject({ destroyed: true, placed: null })
    expect(r.tab.current()).toBeNull()
    expect(r.tab.show(R)).toEqual({ code: 'not_found' })
  })

  it('the canvas tab is outside the TabManager and its tab cap', () => {
    const imports = [
      ...readFileSync(join(__dirname, 'canvas-tab.ts'), 'utf8').matchAll(/from '([^']+)'/g),
    ].map((m) => m[1])
    expect(imports.filter((i) => /tabs\//.test(i ?? ''))).toEqual([])
  })
})

describe('canvas@1 through the bridge', () => {
  it('only the main view’s top frame may open, show, hide or close it', async () => {
    const host = fakeBridgeHost({ origin: O })
    for (const c of [
      BRIDGE_CHANNELS.canvasOpen,
      BRIDGE_CHANNELS.canvasShow,
      BRIDGE_CHANNELS.canvasHide,
      BRIDGE_CHANNELS.canvasClose,
    ])
      for (const who of [host.tab, host.iframe])
        expect(await host.invoke(c.channel, { threadId: T, url: url(1) }, who)).toEqual({
          code: 'origin',
        })
    expect(host.canvas.current()).toBeNull()
  })

  it('the page opens, shows and closes it, and a bad URL rejects with invalid', async () => {
    const host = fakeBridgeHost({ origin: O })
    const d = host.desktop()
    expect(d.supports('canvas@1')).toBe(true)
    await d.canvas.open({ threadId: T, url: url(1) })
    await d.canvas.show(R)
    expect(host.canvas.current()).toBe(T)
    await expect(d.canvas.open({ threadId: T, url: 'https://evil.test/' })).rejects.toEqual({
      code: 'invalid',
    })
    await d.canvas.close()
    expect(host.canvas.current()).toBeNull()
    await expect(d.canvas.show(R)).rejects.toEqual({ code: 'not_found' })
  })

  it('a shell without canvas@1 answers unsupported', async () => {
    const d = fakeBridgeHost({ origin: O, capabilities: ['app@1', 'tabs@1'] }).desktop()
    expect(d.supports('canvas@1')).toBe(false)
    await expect(d.canvas.open({ threadId: T, url: url(1) })).rejects.toEqual({
      code: 'unsupported',
    })
  })
})

describe('the send path, checked in the main process', () => {
  it('a v1 send’s words reach the main view as { threadId, words }, trimmed, and are acked', () => {
    const r = rig()
    r.tab.open({ threadId: T, url: url(1) })
    const m = send('  picked Fri AM ')
    expect(r.tab.receive(r.page(), m)).toEqual(canvasAck(m.id, true))
    expect(r.sent).toEqual([{ threadId: T, words: 'picked Fri AM' }])
  })

  it('a sender that is not this tab’s top frame on its canvas address gets no answer', () => {
    const r = rig()
    expect(r.tab.receive(r.page(), send('no tab'))).toBeNull()
    r.tab.open({ threadId: T, url: url(1) })
    const p = r.page()
    for (const s of [
      { ...p, contentsId: p.contentsId + 1 }, // another view (a work tab, the main view)
      { ...p, isMainFrame: false }, // an iframe inside the page
      { ...p, url: 'https://evil.test/' }, // navigated away somehow
      { ...p, url: url(1, 'th_other') },
    ])
      expect(r.tab.receive(s, send('x'))).toBeNull()
    expect(r.sent).toEqual([])
    expect(r.log).toContain('canvas_send_refused')
  })

  it('overlong or empty words are ok false; a malformed or non-v1 message gets no answer', () => {
    const r = rig()
    r.tab.open({ threadId: T, url: url(1) })
    for (const words of ['x'.repeat(281), '    ', ''])
      expect(acked(r.tab.receive(r.page(), send(words)))).toBe(false)
    for (const raw of [
      send(5),
      send('hi', { threadId: 'th_other' }),
      send('hi', { v: 2 }),
      { words: 'hi' }, // revision 2's bare message
      'hi',
      undefined,
    ])
      expect(r.tab.receive(r.page(), raw)).toBeNull()
    expect(r.sent).toEqual([])
    expect(r.log).toContain('canvas_send_invalid')
  })

  it('more than 1 a second or 20 a minute is dropped (ok false)', () => {
    const r = rig()
    r.tab.open({ threadId: T, url: url(1) })
    expect(acked(r.tab.receive(r.page(), send('a')))).toBe(true)
    r.at(999)
    expect(acked(r.tab.receive(r.page(), send('b')))).toBe(false)
    r.at(1000)
    expect(acked(r.tab.receive(r.page(), send('c')))).toBe(true)
    for (let i = 2; i < 25; i++) {
      r.at(i * 1000)
      r.tab.receive(r.page(), send(`n${i}`))
    }
    expect(r.sent).toHaveLength(SEND_PER_MINUTE)
    expect(r.log).toContain('canvas_send_flood')
    r.at(61_000)
    expect(acked(r.tab.receive(r.page(), send('later')))).toBe(true)
  })

  it('the limit counts only what was sent', () => {
    let t = 0
    const allow = sendLimit(() => t)
    expect(allow()).toBe(true)
    t = 500
    expect(allow()).toBe(false)
    t = 1000
    expect(allow()).toBe(true)
  })

  it('the event names the chat whose canvas sent it, so the web can drop others', () => {
    const r = rig()
    r.tab.open({ threadId: T, url: url(1) })
    r.tab.open({ threadId: 'th_other', url: url(1, 'th_other') })
    const p: CanvasSender = { ...r.page(), url: url(1, 'th_other') }
    r.tab.receive(p, send('yes'))
    expect(r.sent).toEqual([{ threadId: 'th_other', words: 'yes' }])
  })

  it('the words reach the main view only (the fake host pushes to the app’s main frame)', () => {
    const host = fakeBridgeHost({ origin: O })
    const got: CanvasSent[] = []
    host.desktop(host.tab).canvas.onSend((s) => void got.push(s))
    host.desktop(host.iframe).canvas.onSend((s) => void got.push(s))
    const main: IpcSender = host.mainFrame
    const fromMain: CanvasSent[] = []
    host.desktop(main).canvas.onSend((s) => void fromMain.push(s))
    host.canvas.open({ threadId: T, url: url(1) })
    const v = host.canvas
    expect(
      acked(v.receive({ contentsId: 100, isMainFrame: true, url: url(1) }, send('picked Wed PM'))),
    ).toBe(true)
    expect(got).toEqual([])
    expect(fromMain).toEqual([{ threadId: T, words: 'picked Wed PM' }])
    expect(
      BRIDGE_EVENTS.canvasSent.payload.safeParse({ threadId: T, words: 'x', extra: 1 }).success,
    ).toBe(false)
  })
})
