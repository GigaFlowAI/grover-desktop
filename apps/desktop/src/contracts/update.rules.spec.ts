import { BRIDGE_CHANNELS, BRIDGE_EVENTS } from './bridge'
import { fakeBridgeHost } from '../fakes/bridge-host'
import type { UpdateBridge } from '../main/updates/update-api'
import type { UpdateState } from './update'

// `update@1`. The page can say two things, and only the
// app's own page can say them.
const READY: UpdateState = {
  state: 'ready',
  version: '1.1.0',
  changes: ['<b>Faster</b>'],
  newSigner: false,
}
const channels = Object.values(BRIDGE_CHANNELS).filter((c) => c.capability === 'update@1')

function host() {
  const calls: string[] = []
  let tell: (s: UpdateState) => void = () => undefined
  const update: UpdateBridge = {
    show: (on) => (calls.push(`show ${on}`), READY),
    start: () => (calls.push('start'), READY),
    restart: (o) => (
      calls.push(`restart ${o.stopSessions} ${o.closeTabs}`),
      Promise.resolve({ answer: 'restarting' })
    ),
    onChange: (fn) => ((tell = fn), () => undefined),
    dropPage: () => undefined,
    opened: () => undefined,
  }
  return { calls, tell: (s: UpdateState) => tell(s), host: fakeBridgeHost({ update }) }
}

describe('the update@1 contract (bridge 2.4.0)', () => {
  it('three calls and one event', () => {
    expect(channels.map((c) => c.channel).sort()).toEqual([
      'grover:update.restart@1',
      'grover:update.show@1',
      'grover:update.start@1',
    ])
    expect(BRIDGE_EVENTS.updateChanged.channel).toBe('grover:update.changed@1')
  })

  it('no call takes a version, an address, a path or a command', async () => {
    const h = host()
    const { updateShow, updateStart, updateRestart } = BRIDGE_CHANNELS
    for (const extra of ['version', 'url', 'path', 'command', 'script'])
      for (const [channel, base] of [
        [updateShow.channel, { on: true }],
        [updateStart.channel, {}],
        [updateRestart.channel, { stopSessions: true, closeTabs: true }],
      ] as const)
        expect(await h.host.invoke(channel, { ...base, [extra]: 'x' })).toEqual({ code: 'invalid' })
    expect(h.calls).toEqual([])
  })

  it('a tab, a canvas frame or an iframe is refused every call and hears nothing', async () => {
    const h = host()
    for (const sender of [h.host.tab, h.host.iframe]) {
      const page = h.host.desktop(sender)
      await expect(page.update.show(true)).rejects.toEqual({ code: 'origin' })
      await expect(page.update.start()).rejects.toEqual({ code: 'origin' })
      await expect(page.update.restart({ stopSessions: true, closeTabs: true })).rejects.toEqual({
        code: 'origin',
      })
      page.update.onChange(() => h.calls.push('heard'))
      h.tell(READY)
    }
    expect(h.calls).toEqual([])
  })

  it('the app’s own page is answered, and hears whole states only', async () => {
    const h = host()
    const page = h.host.desktop()
    const heard: UpdateState[] = []
    page.update.onChange((s) => heard.push(s))
    expect(await page.update.show(true)).toEqual(READY)
    expect(await page.update.restart({ stopSessions: false, closeTabs: true })).toEqual({
      answer: 'restarting',
    })
    h.tell(READY)
    h.tell({ ...READY, version: 'v2' })
    expect(heard).toEqual([READY])
    expect(h.calls).toEqual(['show true', 'restart false true'])
  })
})
