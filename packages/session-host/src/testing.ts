// Fakes for tests only: never in `providers/index.ts`. A spec registers the fake it needs in a
// registry of its own; `fakeProvider(capabilities)` makes one whose capabilities the spec picks, so
// SandboxHost's spec can run every fallback. `CoreTestHost` is SessionHost@1 as the host core over
// the fake PTY source, with a clock the spec moves (`FakeClock`).
export { fakeProvider } from './fakes/fake-provider'
export { FakePtySource } from './fakes/fake-pty-source'
export { FakeClock } from './fakes/fake-clock'
export { CoreTestHost, testNudgeText, type CoreTestHostOptions } from './fakes/core-test-host'
