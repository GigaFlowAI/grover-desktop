import { BaseWindow, WebContentsView, app, session } from 'electron'
import { join } from 'node:path'
import { fakeTabs, type FakeTabs } from '../../src/fakes'
import type { Rect, TabId } from '../../src/contracts/bridge'
import type { TabsPort } from '../../src/contracts/tabs'
import { startDesktop } from '../../src/main/shell/boot'
import { createShellModule, type ShellHandle } from '../../src/main/shell'
import { secureView } from '../../src/main/shell/secure-view'

// the real shell with the in-memory tabs port, plus real views to stand
// in for the tab views, so a spec sees a view placed over the page. Specs reach it through
// `globalThis.__shell`.

const tabs: FakeTabs = fakeTabs({
  'https://shop.test/cart': { title: 'Shop cart', lines: ['- button "Buy" [ref=e1]'] },
})
const views = new Map<TabId, WebContentsView>()
let handle: ShellHandle | null = null
const colours = ['#e8590c', '#1c7ed6']

/** `show`/`hide` of the fake, mirrored onto a real view the way the real port does. */
const placed: TabsPort = {
  ...tabs,
  open: (i) => tabs.open(i),
  async show(id: TabId, rect: Rect) {
    const r = await tabs.show(id, rect)
    if (!r.ok || !handle) return r
    for (const [other, v] of views) if (other !== id) handle.window.contentView.removeChildView(v)
    let v = views.get(id)
    if (!v) {
      v = secureView({ partition: `grover-test-tab-${id}` })
      const n = views.size
      void v.webContents.loadURL(
        `data:text/html,<body style="margin:0;background:${encodeURIComponent(colours[n % 2] ?? '#888')};color:white;font:24px sans-serif"><p style="padding:16px">Native tab ${id}: a real view placed over the page</p></body>`,
      )
      views.set(id, v)
    }
    handle.window.contentView.addChildView(v)
    v.setBounds(rect)
    return r
  },
  async hide(id: TabId) {
    const r = await tabs.hide(id)
    const v = views.get(id)
    if (v && handle) handle.window.contentView.removeChildView(v)
    return r
  },
}

const shell = createShellModule({
  tabs: () => placed,
  device: () => ({ paired: true, connected: true, deviceId: 'dev_e2e' }),
  onReady: (h) => {
    handle = h
    h.window.setBounds({ x: 0, y: 0, width: 1100, height: 760 })
    // A second view on the Grover origin that is not the main view, to probe the bridge.
    const probe = secureView({
      partition: 'grover-test-probe',
      preload: join(__dirname, '..', 'test', 'shell', 'probe-preload.cjs'),
    })
    void probe.webContents.loadURL(`${process.env['GROVER_DESKTOP_ORIGIN'] ?? ''}/`)
    ;(globalThis as Record<string, unknown>)['__shell'] = {
      handle: h,
      tabs,
      views,
      probe,
      placed,
      session,
    }
  },
})

void (async () => {
  await startDesktop([
    { name: 'tabs', register: (d) => void d.ports.provide('tabs', placed) },
    shell,
  ])
  await tabs.open({ title: 'Cart', url: 'https://shop.test/cart' })
  await tabs.open({ title: 'Docs', url: 'https://docs.test/a?b=1' })
  app.on('window-all-closed', () => app.quit())
  void BaseWindow
})()
