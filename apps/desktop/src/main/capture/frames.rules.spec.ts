import { fakeTabs, FAKE_JPEG_BASE64 } from '../../fakes'
import type { CaptureOptions, TabsPort } from '../../contracts/tabs'
import { FRAME_SHOT, createFrames, rateFor } from './frames'

const URL = 'https://shop.example/cart'
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

async function setup(acting = () => false) {
  jest.useFakeTimers()
  const tabs = fakeTabs({ [URL]: { title: 'Cart', lines: ['- button "Buy" [ref=e1]'] } })
  const shots: CaptureOptions[] = []
  let jpeg = FAKE_JPEG_BASE64
  const port: TabsPort = Object.assign(Object.create(tabs) as TabsPort, {
    capture: async (id: string, o: CaptureOptions) => {
      shots.push(o)
      const r = await tabs.capture(id, o)
      return r.ok ? { ...r, jpeg } : r
    },
  })
  const opened = await tabs.open({ title: 'Cart', url: URL })
  if (!opened.ok) throw new Error('open')
  const sent: { tab: string; seq: number; jpeg: string }[] = []
  const frames = createFrames({
    tabs: port,
    log: jest.fn(),
    acting,
    send: (f) => (sent.push(f), true),
  })
  return { frames, sent, shots, tab: opened.id, change: (j: string) => (jpeg = j), tabs }
}
afterEach(() => jest.useRealTimers())

describe('frames only while asked', () => {
  it('nothing is captured and no timer runs until the API asks', async () => {
    const { shots, sent } = await setup()
    await jest.advanceTimersByTimeAsync(10_000)
    expect(shots).toHaveLength(0)
    expect(sent).toHaveLength(0)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('fps 0 stops: no capture after it, and no timer left', async () => {
    const { frames, shots, tab, change } = await setup()
    frames.request({ tab, fps: 1 })
    await flush()
    change('/9j/AAAA')
    await jest.advanceTimersByTimeAsync(1000)
    const before = shots.length
    frames.request({ tab, fps: 0 })
    await jest.advanceTimersByTimeAsync(5000)
    expect(shots).toHaveLength(before)
    expect(frames.watching(tab)).toBe(false)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('a closed tab ends its frames', async () => {
    const { frames, tab, tabs, shots } = await setup()
    frames.request({ tab, fps: 1 })
    await flush()
    await tabs.close(tab)
    await jest.advanceTimersByTimeAsync(1000)
    const n = shots.length
    await jest.advanceTimersByTimeAsync(5000)
    expect(shots.length).toBe(n)
    expect(frames.watching(tab)).toBe(false)
  })
})

describe('a frame is small, slow and new', () => {
  it('JPEG quality 60, at most 1280 px and 200 KB', async () => {
    const { frames, shots, tab } = await setup()
    frames.request({ tab, fps: 1 })
    await flush()
    expect(shots[0]).toEqual({ quality: 60, maxWidth: 1280, maxBytes: 200 * 1024 })
    expect(FRAME_SHOT.quality).toBe(60)
  })

  it('at most 1 a second idle and 2 acting, whatever was asked', () => {
    expect(rateFor(2, false)).toBe(1)
    expect(rateFor(2, true)).toBe(2)
    expect(rateFor(0.5, true)).toBe(0.5)
    expect(rateFor(0, true)).toBe(0)
  })

  it('idle, a changing page sends one frame a second; seq rises by one', async () => {
    const { frames, sent, tab, change } = await setup()
    frames.request({ tab, fps: 2 })
    await flush()
    for (let i = 0; i < 3; i++) {
      change(`/9j/frame${i}`)
      await jest.advanceTimersByTimeAsync(1000)
    }
    expect(sent.map((f) => f.seq)).toEqual([0, 1, 2, 3])
  })

  it('acting, up to 2 a second', async () => {
    let acting = true
    const { frames, sent, tab, change } = await setup(() => acting)
    frames.request({ tab, fps: 2 })
    await flush()
    for (let i = 0; i < 4; i++) {
      change(`/9j/frame${i}`)
      await jest.advanceTimersByTimeAsync(500)
    }
    expect(sent.length).toBeGreaterThanOrEqual(4)
    acting = false
  })

  it('an unchanged frame is skipped', async () => {
    const { frames, sent, tab } = await setup()
    frames.request({ tab, fps: 1 })
    await flush()
    await jest.advanceTimersByTimeAsync(5000)
    expect(sent).toHaveLength(1)
  })

  it('a frame is not queued behind a socket that cannot keep up', async () => {
    jest.useFakeTimers()
    const tabs = fakeTabs({ [URL]: { title: 'Cart', lines: [] } })
    const o = await tabs.open({ title: 'Cart', url: URL })
    if (!o.ok) throw new Error('open')
    const send = jest.fn(() => true)
    const frames = createFrames({
      tabs,
      log: jest.fn(),
      acting: () => false,
      send,
      backlog: () => 5_000_000,
    })
    frames.request({ tab: o.id, fps: 1 })
    await jest.advanceTimersByTimeAsync(3000)
    expect(send).not.toHaveBeenCalled()
    frames.stopAll()
  })
})
