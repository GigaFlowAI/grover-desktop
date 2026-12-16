// the fakes the shell, tabs and device specs (and the web canvas's specs) build on.
export { fakeTabs, FAKE_JPEG_BASE64, type FakePage, type FakeInput, type FakeTabs } from './tabs'
export {
  fakeDeviceSocket,
  SOCKET_PATH,
  type CallOutcome,
  type FakeDeviceSocket,
  type FakeDeviceSocketOptions,
} from './device-socket'
export { fakeBridgeHost, type FakeBridgeHost, type FakeBridgeHostOptions } from './bridge-host'
export { fakeMessagesPart, type FakeMessagesPart } from './messages-part'
export { fakeTextsSetup, providersWithFakeTexts, type FakeTextsSetupOptions } from './texts-setup'
export { fakeCanvasTab, fakeCanvasViews, type FakeCanvasView, type FakeCanvasViews } from './canvas'
export {
  DANA,
  LEE,
  fakeAccountTabs,
  fakeBrowserFiles,
  fakePersonTabs,
  fakePersonTabsWithStore,
  savedFileFor,
  fakePersonViews,
  type FakeBrowserFiles,
  type FakePersonView,
  type FakePersonViews,
} from './browser'
