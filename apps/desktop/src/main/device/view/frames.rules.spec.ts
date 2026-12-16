import { rig, type Rig } from '../testing'
import { SESSION, viewManifest } from './testing'

// a view page's frames are the work tabs' frames: the
// cloud asks with `grover/frames { tab: page, fps }`, the desktop sends `notifications/grover/frame`
// only while asked, and they stop when the page closes. A view page sends no `tab` or `step` notice.

let r: Rig | undefined
afterEach(async () => {
  await r?.close()
  r = undefined
})

const FRAME = 'notifications/grover/frame'
const frames = (x: Rig) => x.socket.notifications.filter((n) => n.method === FRAME)
const wait = (ms: number) => new Promise((res) => setTimeout(res, ms))
const resultText = (out: unknown): Record<string, unknown> =>
  JSON.parse(
    (out as { message: { result: { content: { text: string }[] } } }).message.result.content[0]
      ?.text ?? '{}',
  ) as Record<string, unknown>

async function viewPage(x: Rig): Promise<string> {
  await x.socket.call('tools/call', {
    name: 'view_session_open',
    arguments: {
      session: SESSION,
      profile: 'ephemeral',
      viewport: { width: 1280, height: 800 },
      blocked: ['trygrover.ai'],
    },
  })
  const opened = resultText(
    await x.socket.call('tools/call', {
      name: 'view_page_open',
      arguments: { session: SESSION, url: 'https://shop.example/cart' },
    }),
  )
  return opened['id'] as string
}

describe('view frames', () => {
  it('none until asked; they flow while asked and stop when asked to', async () => {
    r = await rig({ manifest: () => viewManifest() })
    await r.pair()
    const page = await viewPage(r)
    await wait(200)
    expect(frames(r)).toEqual([])
    r.socket.setFrames(page, 1)
    const f = await r.socket.waitForNotification(FRAME)
    expect((f as { params: { tab: string } }).params.tab).toBe(page)
    r.socket.setFrames(page, 0)
    await wait(100)
    const seen = frames(r).length
    await wait(1300)
    expect(frames(r)).toHaveLength(seen)
  })

  it('frames stop when the view page closes; it never sent a tab notice', async () => {
    r = await rig({ manifest: () => viewManifest() })
    await r.pair()
    const page = await viewPage(r)
    r.socket.setFrames(page, 1)
    await r.socket.waitForNotification(FRAME)
    await r.socket.call('tools/call', {
      name: 'view_page_close',
      arguments: { session: SESSION, page },
    })
    await wait(100)
    const seen = frames(r).length
    await wait(1300)
    expect(frames(r)).toHaveLength(seen)
    expect(r.socket.notifications.filter((n) => n.method === 'notifications/grover/tab')).toEqual(
      [],
    )
  })
})
