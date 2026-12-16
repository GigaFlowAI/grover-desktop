import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CANVAS_PAGE_SEND } from '../contracts/canvas-address'
import { canvasAck } from '../contracts/canvas-protocol'
import {
  buildCanvasHost,
  canvasThreadArg,
  exposesCanvas,
  NO_WEBRTC,
  removeWebRtc,
} from './canvas-preload.rules'

// the canvas tab's own preload exposes only
// `groverCanvasHost.post`, the transport the served shim uses, only in the canvas view's top frame;
// it checks the click here and hands the v1 `send` to main, whose `ack` it passes back.

const msg = (o: Record<string, unknown> = {}) => ({
  grover: 'canvas',
  v: 1,
  kind: 'send',
  id: 'k1',
  words: 'picked Fri AM',
  ...o,
})

function rig(
  active = true,
  answer: (m: unknown) => unknown = (m) => canvasAck((m as { id: string }).id, true),
) {
  const sent: unknown[] = []
  let isActive = active
  const host = buildCanvasHost({
    send: (m) => {
      sent.push(m)
      return Promise.resolve(answer(m))
    },
    active: () => isActive,
  })
  return { host, sent, setActive: (a: boolean) => void (isActive = a) }
}

describe('window.groverCanvasHost, the desktop transport', () => {
  it('exposes post and nothing else', () => {
    expect(Object.keys(rig().host)).toEqual(['post'])
  })

  it('a click hands the v1 send to main and passes back its ack', async () => {
    const r = rig()
    await expect(r.host.post(msg())).resolves.toEqual(canvasAck('k1', true))
    expect(r.sent).toEqual([msg()])
  })

  it('without user activation (a timer, on load) nothing is sent; ok false', async () => {
    const r = rig(false)
    await expect(r.host.post(msg())).resolves.toEqual(canvasAck('k1', false))
    expect(r.sent).toEqual([])
    r.setActive(true)
    await expect(r.host.post(msg())).resolves.toEqual(canvasAck('k1', true))
  })

  it('overlong or empty words are refused before they leave; ok false', async () => {
    const r = rig()
    for (const words of ['x'.repeat(281), '', '   '])
      await expect(r.host.post(msg({ words }))).resolves.toEqual(canvasAck('k1', false))
    expect(r.sent).toEqual([])
  })

  it('a message that is not a v1 send gets no answer and never leaves', async () => {
    const r = rig()
    for (const bad of [msg({ v: 2 }), msg({ extra: 1 }), { words: 'hi' }, 'hi', null])
      await expect(r.host.post(bad)).resolves.toBeNull()
    expect(r.sent).toEqual([])
  })

  it('a refusal, a stray answer or a failed transport is ok false, never a throw into the page', async () => {
    await expect(rig(true, () => canvasAck('k1', false)).host.post(msg())).resolves.toEqual(
      canvasAck('k1', false),
    )
    await expect(rig(true, () => canvasAck('other', true)).host.post(msg())).resolves.toEqual(
      canvasAck('k1', false),
    )
    await expect(rig(true, () => null).host.post(msg())).resolves.toEqual(canvasAck('k1', false))
    const broken = buildCanvasHost({
      send: () => Promise.reject(new Error('x')),
      active: () => true,
    })
    await expect(broken.post(msg())).resolves.toEqual(canvasAck('k1', false))
  })

  it('only a view started with --grover-canvas=<threadId>, and only its top frame', () => {
    expect(canvasThreadArg(['electron', '--grover-canvas=th_crew1'])).toBe('th_crew1')
    expect(canvasThreadArg(['electron', '--grover-origin=https://x.test'])).toBeNull()
    expect(canvasThreadArg(['--grover-canvas='])).toBeNull()
    expect(canvasThreadArg(['--grover-canvas=../x'])).toBeNull()
    expect(exposesCanvas({ threadId: 'th_crew1', isMainFrame: true })).toBe(true)
    expect(exposesCanvas({ threadId: 'th_crew1', isMainFrame: false })).toBe(false)
    expect(exposesCanvas({ threadId: null, isMainFrame: true })).toBe(false)
  })

  it('the canvas preload exposes only groverCanvasHost, never groverDesktop or a bridge channel', () => {
    const src = readFileSync(join(__dirname, 'canvas.ts'), 'utf8')
    expect(src.match(/exposeInMainWorld/g)).toHaveLength(1)
    expect(src).toMatch(/exposeInMainWorld\(\s*'groverCanvasHost'/)
    expect(src).not.toMatch(/'groverCanvas'/)
    expect(src).not.toMatch(
      /groverDesktop|BRIDGE_CHANNELS|buildApi|ipcRenderer\.on\b|ipcRenderer\.send\b/,
    )
    expect(src).toContain('CANVAS_PAGE_SEND')
    expect(CANVAS_PAGE_SEND).toBe('grover:canvaspage.send@1')
  })
})

describe('no WebRTC in the canvas page', () => {
  it('the page world loses RTCPeerConnection and its kin, and cannot put them back', () => {
    const g = globalThis as Record<string, unknown>
    class Fake {}
    for (const n of NO_WEBRTC) g[n] = Fake
    removeWebRtc(NO_WEBRTC)
    for (const n of NO_WEBRTC) expect(g[n]).toBeUndefined()
  })

  it('the preload runs it in the main world before anything else', () => {
    const src = readFileSync(join(__dirname, 'canvas.ts'), 'utf8')
    expect(src).toMatch(
      /executeInMainWorld\(\{ func: removeWebRtc, args: \[\[\.\.\.NO_WEBRTC\]\] \}\)/,
    )
    expect(src.indexOf('executeInMainWorld')).toBeLessThan(src.indexOf('exposeInMainWorld'))
  })
})
