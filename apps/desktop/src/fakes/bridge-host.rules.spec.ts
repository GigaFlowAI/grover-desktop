import { BRIDGE_CHANNELS } from '../contracts/bridge'
import { fakeBridgeHost } from './bridge-host'
import { fakeTabs } from './tabs'

// the fake host answers
// the bridge the way the real shell's must, from the first caller to the last.
const rect = { x: 10, y: 10, width: 200, height: 100 }
const setup = async () => {
  const tabs = fakeTabs()
  const host = fakeBridgeHost({ tabs })
  const opened = await tabs.open({ title: 'Cart', url: 'https://shop.test/cart' })
  if (!opened.ok) throw new Error('open')
  return { host, tabs, id: opened.id, desktop: host.desktop() }
}

describe('the page sees window.groverDesktop', () => {
  it('reports the bridge version and capabilities, and supports() is honest', async () => {
    const { desktop } = await setup()
    expect(desktop.capabilities).toEqual([
      'app@1',
      'tabs@1',
      'device@1',
      'setup@1',
      'profile@1',
      'canvas@1',
      'browser@1',
      'pty@1',
      'screen@1',
      'update@1',
      'pick@1',
    ])
    expect(desktop.supports('tabs@1')).toBe(true)
    const old = fakeBridgeHost({ capabilities: ['app@1'] }).desktop()
    expect(old.supports('tabs@1')).toBe(false)
  })

  it('a shell without tabs@1 answers its channels unsupported, rejecting with a BridgeError', async () => {
    const old = fakeBridgeHost({ capabilities: ['app@1'] }).desktop()
    await expect(old.tabs.list()).rejects.toEqual({ code: 'unsupported' })
  })

  it('show places the tab and list says it is shown; hide takes it away', async () => {
    const { desktop, tabs, id } = await setup()
    await desktop.tabs.show(id, rect)
    await expect(tabs.list()).resolves.toMatchObject([{ id, shown: true }])
    await desktop.tabs.hide(id)
    expect(await desktop.tabs.list()).toMatchObject([{ id, shown: false }])
  })

  it('a rect with no area, or outside the viewport, hides', async () => {
    const { desktop, id } = await setup()
    await desktop.tabs.show(id, rect)
    await desktop.tabs.show(id, { ...rect, width: 0 })
    expect(await desktop.tabs.list()).toMatchObject([{ shown: false }])
    await desktop.tabs.show(id, rect)
    await desktop.tabs.show(id, { x: 5000, y: 0, width: 10, height: 10 })
    expect(await desktop.tabs.list()).toMatchObject([{ shown: false }])
  })

  it('onChange delivers the parsed tab list, and stops after unsubscribe', async () => {
    const { desktop, id } = await setup()
    const seen: unknown[] = []
    const off = desktop.tabs.onChange((t) => seen.push(t))
    await desktop.tabs.show(id, rect)
    await new Promise((r) => setTimeout(r, 5))
    expect(seen.at(-1)).toMatchObject([{ id, shown: true }])
    off()
    const n = seen.length
    await desktop.tabs.hide(id)
    await new Promise((r) => setTimeout(r, 5))
    expect(seen).toHaveLength(n)
  })

  it('device status carries no token, and follows setDevice', async () => {
    const { host, desktop } = await setup()
    expect(await desktop.device.status()).toEqual({ paired: false, connected: false })
    host.setDevice({ paired: true, connected: true, deviceId: 'd1' })
    expect(await desktop.device.status()).toEqual({ paired: true, connected: true, deviceId: 'd1' })
  })

  it('an unknown tab is not_found, bad arguments are invalid', async () => {
    const { host, desktop } = await setup()
    await expect(desktop.tabs.hide('nope')).rejects.toEqual({ code: 'not_found' })
    expect(await host.invoke(BRIDGE_CHANNELS.tabsShow.channel, { id: 't1' })).toEqual({
      code: 'invalid',
    })
  })
})

describe('only the app main frame may call', () => {
  it.each(['tab', 'iframe'] as const)(
    '%s is refused origin on every channel and the port is untouched',
    async (who) => {
      const { host, id } = await setup()
      for (const c of Object.values(BRIDGE_CHANNELS)) {
        expect(
          await host.invoke(
            c.channel,
            c.channel.includes('show') ? { id, rect } : { id },
            host[who],
          ),
        ).toEqual({ code: 'origin' })
      }
      expect(host.refused).toHaveLength(Object.keys(BRIDGE_CHANNELS).length)
      await expect(host.tabs.list()).resolves.toMatchObject([{ shown: false }])
    },
  )

  it('through the page API the refused caller gets a BridgeError', async () => {
    const { host } = await setup()
    await expect(host.desktop(host.tab).tabs.list()).rejects.toEqual({ code: 'origin' })
  })
})
