import { app } from 'electron'
import { join } from 'node:path'
import { fakeTabs } from '../../src/fakes'
import { unsupportedPtyBridge } from '../../src/main/pty/pty-unsupported'
import { startDesktop } from '../../src/main/shell/boot'
import { createShellModule } from '../../src/main/shell'
import { secureView } from '../../src/main/shell/secure-view'
import { createUpdatesModule, type UpdatesTestInstall } from '../../src/main/updates/updates'

// the real shell, bridge and updates module, with a pretend
// Mac's tools and Applications folder and a local release (test/updates/fake-mac.ts).
const env = (key: string): string => process.env[key] ?? ''
const tabs = fakeTabs()
// A work tab of Grover's that nothing shows.
if (env('GROVER_TEST_TAB'))
  void tabs.open({ url: env('GROVER_TEST_TAB'), title: 'Order form', profile: 'default' })

;(app as unknown as { setVersion(v: string): void }).setVersion(env('GROVER_TEST_VERSION'))
const install = JSON.parse(env('GROVER_TEST_UPDATE')) as UpdatesTestInstall

void startDesktop([
  { name: 'tabs', register: (d) => void d.ports.provide('tabs', tabs) },
  {
    name: 'pty',
    register: (d) =>
      void d.ports.provide('ptys', {
        ...unsupportedPtyBridge(),
        liveIds: () => env('GROVER_TEST_SESSIONS').split(',').filter(Boolean),
      }),
  },
  createUpdatesModule(install),
  createShellModule({
    tabs: () => tabs,
    onReady: (h) => {
      // A second view on the app's own origin that is not the main view.
      const probe = secureView({
        partition: 'grover-test-probe',
        preload: join(__dirname, '..', 'test', 'shell', 'probe-preload.cjs'),
      })
      void probe.webContents.loadURL(`${env('GROVER_DESKTOP_ORIGIN')}/`)
      ;(globalThis as Record<string, unknown>)['__shell'] = { handle: h, probe }
    },
  }),
])
