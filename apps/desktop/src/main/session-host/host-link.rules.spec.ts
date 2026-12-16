import type { TabDown } from '@grover/agent-session'
import { DETACHED_KEPT, HostLink } from './host-link'
import type { HostToMain, MainSide, MainToHost } from './protocol'

// main's end of a session's link. Frames are held only while an
// attach is pending; a detached attachment's frames, and frames for none this side knows, are
// dropped; calls answer in order and all hear `ended` once the link closes.

function fakePort() {
  const fns = new Set<(m: HostToMain) => void>()
  const posted: MainToHost[] = []
  const port: MainSide = {
    post: (m) => void posted.push(m),
    onMessage(fn) {
      fns.add(fn)
      return () => void fns.delete(fn)
    },
  }
  const hear = (m: HostToMain): void => fns.forEach((fn) => fn(m))
  return { port, posted, hear, listeners: () => fns.size }
}

const bytes = (t: string): TabDown => ({ kind: 'bytes', bytes: new TextEncoder().encode(t) })
const text = (fs: TabDown[]): string =>
  fs.map((f) => (f.kind === 'bytes' ? new TextDecoder().decode(f.bytes) : '')).join('|')
const tick = () => new Promise((r) => setTimeout(r, 0))

describe('the link to a host process', () => {
  it('frames before the attach answer reach the tab first; then live frames', async () => {
    const p = fakePort()
    const link = new HostLink(p.port, () => undefined)
    const got: TabDown[] = []
    const attached = link.attach('input', (f) => got.push(f))
    const rid = p.posted[0]?.rid ?? 0
    p.hear({ t: 'frame', attachment: 'a1', frame: bytes('screen') })
    p.hear({ t: 'reply', rid, ok: true, value: { id: 'a1' } })
    await expect(attached).resolves.toBe('a1')
    p.hear({ t: 'frame', attachment: 'a1', frame: bytes('live') })
    expect(text(got)).toBe('screen|live')
  })

  it('with no attach pending, a frame for an unknown attachment is dropped, never held', async () => {
    const p = fakePort()
    const link = new HostLink(p.port, () => undefined)
    p.hear({ t: 'frame', attachment: 'ghost', frame: bytes('stray') })
    const got: TabDown[] = []
    const attached = link.attach('input', (f) => got.push(f))
    p.hear({ t: 'reply', rid: p.posted[0]?.rid ?? 0, ok: true, value: { id: 'ghost' } })
    await attached
    expect(got).toEqual([])
  })

  it('a detached attachment hears nothing more, even while another attach is pending', async () => {
    const p = fakePort()
    const link = new HostLink(p.port, () => undefined)
    const got: TabDown[] = []
    const first = link.attach('input', (f) => got.push(f))
    p.hear({ t: 'reply', rid: p.posted[0]?.rid ?? 0, ok: true, value: { id: 'a1' } })
    await first
    expect(link.detach('a1')).toBe(true)
    expect(link.detach('a1')).toBe(false)
    const second = link.attach('input', () => undefined)
    p.hear({ t: 'frame', attachment: 'a1', frame: bytes('late') })
    p.hear({ t: 'reply', rid: p.posted[1]?.rid ?? 0, ok: true, value: { id: 'a2' } })
    await second
    expect(got).toEqual([])
  })

  it('the detached ids it remembers are capped: the oldest go first, a re-attached id leaves', async () => {
    const p = fakePort()
    const link = new HostLink(p.port, () => undefined)
    const attachAs = async (id: string): Promise<void> => {
      const done = link.attach('input', () => undefined)
      p.hear({ t: 'reply', rid: p.posted.at(-1)?.rid ?? 0, ok: true, value: { id } })
      await done
    }
    for (let i = 0; i < DETACHED_KEPT + 10; i++) {
      await attachAs(`d${i}`)
      link.detach(`d${i}`)
    }
    expect(link.detachedCount).toBe(DETACHED_KEPT)
    // The newest is still remembered: its late frame is dropped while another attach is pending.
    const last = `d${DETACHED_KEPT + 9}`
    const got: TabDown[] = []
    const again = link.attach('input', (f) => got.push(f))
    p.hear({ t: 'frame', attachment: last, frame: bytes('late') })
    p.hear({ t: 'reply', rid: p.posted.at(-1)?.rid ?? 0, ok: true, value: { id: last } })
    await again
    expect(got).toEqual([])
    // Attached again, it is no longer a detached id.
    expect(link.detachedCount).toBe(DETACHED_KEPT - 1)
    link.close()
    expect(link.detachedCount).toBe(0)
  })

  it('close answers every waiting call `ended`, stops listening, and refuses new calls', async () => {
    const p = fakePort()
    const link = new HostLink(p.port, () => undefined)
    const waiting = link.call({ op: 'share' })
    link.close()
    await expect(waiting).rejects.toMatchObject({ code: 'ended' })
    await expect(link.call({ op: 'pause' })).rejects.toMatchObject({ code: 'ended' })
    expect(p.listeners()).toBe(0)
  })

  it('the agent’s own exit is passed on once; a refusal carries its code', async () => {
    const p = fakePort()
    let exits = 0
    const link = new HostLink(p.port, () => exits++)
    const refused = link.call({ op: 'share' })
    p.hear({ t: 'reply', rid: p.posted[0]?.rid ?? 0, ok: false, code: 'view-input' })
    await expect(refused).rejects.toMatchObject({ code: 'view-input' })
    p.hear({ t: 'exit', code: 0 })
    await tick()
    expect(exits).toBe(1)
  })
})
