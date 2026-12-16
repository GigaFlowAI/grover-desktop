import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CANVAS_PAGE_SEND } from '../contracts/canvas-address'
import {
  buildCanvasApi,
  canvasThreadArg,
  exposesCanvas,
  NO_WEBRTC,
  removeWebRtc,
} from './canvas-preload.rules'

// the canvas tab's own preload exposes only
// `groverCanvas.send`, only in the canvas view's top frame, only on a real click, 1–280 characters.

function rig(active = true) {
  const sent: string[] = []
  let isActive = active
  const api = buildCanvasApi({
    send: (w) => {
      sent.push(w)
      return Promise.resolve(true)
    },
    active: () => isActive,
  })
  return { api, sent, setActive: (a: boolean) => void (isActive = a) }
}

describe('window.groverCanvas', () => {
  it('exposes send and nothing else', () => {
    expect(Object.keys(rig().api)).toEqual(['send'])
  })

  it('a click sends the trimmed words', async () => {
    const r = rig()
    await expect(r.api.send('  picked Fri AM ')).resolves.toBe(true)
    expect(r.sent).toEqual(['picked Fri AM'])
  })

  it('without user activation (a timer, on load) nothing is sent', async () => {
    const r = rig(false)
    await expect(r.api.send('picked Fri AM')).resolves.toBe(false)
    expect(r.sent).toEqual([])
    r.setActive(true)
    await expect(r.api.send('picked Fri AM')).resolves.toBe(true)
  })

  it('overlong, empty or non-text words are refused before they leave', async () => {
    const r = rig()
    for (const w of ['x'.repeat(281), '', '   ', 7, { words: 'x' }, null])
      await expect(r.api.send(w as string)).resolves.toBe(false)
    expect(r.sent).toEqual([])
    await expect(r.api.send('x'.repeat(280))).resolves.toBe(true)
  })

  it('a refusal or a failed transport resolves false, never throws into the page', async () => {
    const no = buildCanvasApi({ send: () => Promise.resolve(false), active: () => true })
    await expect(no.send('hi')).resolves.toBe(false)
    const broken = buildCanvasApi({
      send: () => Promise.reject(new Error('x')),
      active: () => true,
    })
    await expect(broken.send('hi')).resolves.toBe(false)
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

  it('the canvas preload never exposes groverDesktop or any bridge channel', () => {
    const src = readFileSync(join(__dirname, 'canvas.ts'), 'utf8')
    expect(src.match(/exposeInMainWorld/g)).toHaveLength(1)
    expect(src).toMatch(/exposeInMainWorld\(\s*'groverCanvas'/)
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
