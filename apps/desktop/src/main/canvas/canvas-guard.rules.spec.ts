import type { RequestSession } from '../tabs/view-guard'
import { guardCanvas } from './canvas-guard'

// the canvas partition refuses every request but its canvas
// URL and data:, so the served CSP is not the only wall.
const O = 'https://app.trygrover.ai'
const T = 'th_crew1'
const canvas = `${O}/api/v1/canvas/${T}/v/3?k=key1`

type Listener = Parameters<RequestSession['webRequest']['onBeforeRequest']>[0]

function fakeSession() {
  const listeners: Listener[] = []
  const session: RequestSession = {
    webRequest: { onBeforeRequest: (l) => void listeners.push(l) },
  }
  const ask = (url: string, webContentsId?: number): Promise<boolean> =>
    new Promise((resolve) => {
      const l = listeners[listeners.length - 1]
      if (!l) throw new Error('no listener')
      l({ url, ...(webContentsId === undefined ? {} : { webContentsId }) }, (r) =>
        resolve(!r.cancel),
      )
    })
  return { session, listeners, ask }
}

describe('the canvas partition’s request guard', () => {
  it('the canvas URL and data: pass; every other request is cancelled', async () => {
    const s = fakeSession()
    guardCanvas(s.session, { origin: O, threadId: T })
    expect(await s.ask(canvas, 7)).toBe(true)
    expect(await s.ask('data:image/png;base64,AAAA', 7)).toBe(true)
    expect(await s.ask(`${O}/api/v1/threads`, 7)).toBe(false)
    expect(await s.ask(`${O}/api/v1/auth/me`, 7)).toBe(false)
  })

  it('a fetch, an outside image or script, and a worker’s request are refused', async () => {
    const s = fakeSession()
    guardCanvas(s.session, { origin: O, threadId: T })
    expect(await s.ask('https://evil.test/collect?d=secret', 7)).toBe(false)
    expect(await s.ask('https://cdn.example.test/lib.js', 7)).toBe(false)
    expect(await s.ask('https://images.example.test/a.png', 7)).toBe(false)
    expect(await s.ask('https://evil.test/worker-fetch')).toBe(false) // no page id
    expect(await s.ask('wss://evil.test/')).toBe(false)
  })

  it('navigating to another chat’s canvas or off the canvas is refused', async () => {
    const s = fakeSession()
    guardCanvas(s.session, { origin: O, threadId: T })
    expect(await s.ask(`${O}/api/v1/canvas/th_other/v/1?k=k`, 7)).toBe(false)
    expect(await s.ask('https://evil.test/', 7)).toBe(false)
  })

  it('one listener per session; a closed tab lets nothing through', async () => {
    const s = fakeSession()
    guardCanvas(s.session, { origin: O, threadId: T })
    const stop = guardCanvas(s.session, { origin: O, threadId: T })
    expect(s.listeners).toHaveLength(1)
    stop()
    expect(await s.ask(canvas, 7)).toBe(false)
    expect(await s.ask('data:text/plain,x', 7)).toBe(false)
  })
})
