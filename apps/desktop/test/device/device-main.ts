import { app, safeStorage } from 'electron'
import { fakeTabs } from '../../src/fakes'
import { compose, type DesktopModule } from '../../src/main/compose'
import { createCapabilitiesModule } from '../../src/main/capabilities'
import { createDeviceModule, currentDevice } from '../../src/main/device/module'
import { desktopUserAgent } from '../../src/main/user-agent'
// eslint-disable-next-line local-rules/cross-domain-barrel -- an e2e is a test; the rule only knows *.spec.ts
import { CART, CART_URL } from '../../src/main/device/testing'

// the e2e's main process. The real device module,
// over a fake tabs port (no real tabs here), pointed at the fixture socket by
// GROVER_ORIGIN, and paired with GROVER_PAIR_LINK once it is up. Bundled by the spec (esbuild).
// A CI box has no key ring, and the device refuses to store a token it cannot encrypt.
// This test main alone opts into Chromium's plain-text backend; the shipped module does not.
app.commandLine.appendSwitch('password-store', 'basic')
safeStorage.setUsePlainTextEncryption(true) // and `allowPlainText` below

const tabs: DesktopModule = {
  name: 'tabs',
  register: (deps) => deps.ports.provide('tabs', fakeTabs({ [CART_URL]: CART })),
}
// The shell isn't here: its menu slot is a no-op, so the registry has somewhere to put items, and
// there is no main view to drag from.
const menu: DesktopModule = {
  name: 'shell',
  register: (deps) => {
    deps.ports.provide('menu', { setItems: () => undefined })
    deps.ports.provide('mainView', { drag: () => Promise.resolve(false) })
  },
}

void app.whenReady().then(async () => {
  const { createPorts } = await import('../../src/main/compose')
  await compose(
    {
      origin: process.env['GROVER_ORIGIN'] ?? '',
      identity: desktopUserAgent('0.0.0', 'linux'),
      log: (event, fields) => console.log(JSON.stringify({ event, ...fields })),
      ports: createPorts(),
    },
    [tabs, menu, createCapabilitiesModule(), createDeviceModule({ allowPlainText: true })],
  )
  const r = await currentDevice()?.pair(process.env['GROVER_PAIR_LINK'] ?? '')
  console.log(JSON.stringify({ event: 'e2e_paired', ok: r?.ok ?? false }))
})
