import { join } from 'node:path'
import type { Platform } from '@grover/device-protocol'
import { fakeMessagesPart, fakeTabs, fakeTextsSetup, providersWithFakeTexts } from '../../src/fakes'
import { PANE_URLS } from '../../src/main/capabilities/macos/panes'
import { setupAreasFor, startCapabilities } from '../../src/main/capabilities/registry'
import type { Capabilities } from '../../src/main/capabilities/types'
import { startDesktop } from '../../src/main/shell/boot'
import { createShellModule } from '../../src/main/shell'
import { secureView } from '../../src/main/shell/secure-view'

// the real shell and bridge with the real registry,
// started for the platform GROVER_E2E_PLATFORM names (default: this one). The Messages part is the
// in-memory fake (no Messages, no permissions on this machine), and the device channel is a fake
// that pairs any link it is given. Specs reach them through `globalThis.__setup`.

const platform = (process.env['GROVER_E2E_PLATFORM'] ?? 'linux') as Platform
const part = fakeMessagesPart()
const opened: string[] = []
const pairs: string[] = []
let paired = false
let caps: Capabilities | null = null

const shell = createShellModule({
  capabilities: () => caps,
  setupAreas: setupAreasFor(platform),
  onReady: (h) => {
    h.window.setBounds({ x: 0, y: 0, width: 1100, height: 760 })
    // A second view on the Grover origin that is not the main view, to probe the bridge.
    const probe = secureView({
      partition: 'grover-test-probe',
      preload: join(__dirname, '..', 'test', 'shell', 'probe-preload.cjs'),
    })
    void probe.webContents.loadURL(`${process.env['GROVER_DESKTOP_ORIGIN'] ?? ''}/`)
    ;(globalThis as Record<string, unknown>)['__setup'] = { handle: h, part, opened, pairs, probe }
    ;(globalThis as Record<string, unknown>)['__shell'] = { handle: h }
  },
})

void (async () => {
  // Before `ready`: startDesktop turns the sandbox on, which must happen first.
  // The real registry; its macOS line brings the texts calls over the in-memory part.
  const texts = fakeTextsSetup(part, {
    openSettings: (pane) => (opened.push(PANE_URLS[pane]), Promise.resolve()),
  })
  caps = await startCapabilities(
    {
      platform,
      appVersion: '0.1.0',
      log: () => undefined,
      host: () => null,
      drag: () => Promise.resolve(false),
      openSystemSettings: () => Promise.resolve(),
    },
    { osVersion: 'e2e', providers: providersWithFakeTexts(texts) },
  )
  await startDesktop([
    { name: 'tabs', register: (d) => void d.ports.provide('tabs', fakeTabs()) },
    shell,
    {
      name: 'device',
      register: (d) =>
        void d.ports.provide('device', {
          status: () => ({ paired, connected: paired }),
          name: 'Grover desktop (macos)',
          pair: (link) => {
            pairs.push(link)
            paired = true
            return Promise.resolve({ ok: true, deviceId: 'dev_e2e' })
          },
        }),
    },
  ])
})()
