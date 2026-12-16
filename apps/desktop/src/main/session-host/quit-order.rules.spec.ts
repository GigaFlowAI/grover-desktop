import type { EventEmitter } from 'node:events'
import { rmSync } from 'node:fs'
import { app as electronApp } from 'electron'
import { MODULES, compose, createPorts, type DesktopModule } from '../compose'
import { QUIT_CLOSE_MS } from '../device/socket'
import { LocalHost, STOP_ALL_MS } from './local-host'
import { createSessionsModule } from './module'

// no session outlives the app. compose stops the modules one
// after another in reverse order, and the sessions module is early in the list, so its own stop
// would start only after the device channel's close (QUIT_CLOSE_MS) and the providers'. The
// sessions therefore start ending at the quit itself (`before-quit`), so `stopAll` fits inside the
// shell's quit wait (shell/boot.ts QUIT_WAIT_MS, 2 s).

jest.setTimeout(20_000)
jest.mock('electron', () => {
  const events = jest.requireActual<{ EventEmitter: typeof EventEmitter }>('node:events')
  const fs = jest.requireActual<{ mkdtempSync(prefix: string): string }>('node:fs')
  const os = jest.requireActual<{ tmpdir(): string }>('node:os')
  const userData = fs.mkdtempSync(`${os.tmpdir()}/ags-quit-`)
  return { app: Object.assign(new events.EventEmitter(), { getPath: () => userData }) }
})

const QUIT_WAIT_MS = 2_000
const app = electronApp as unknown as EventEmitter & { getPath(name: string): string }

afterAll(() => rmSync(app.getPath('userData'), { recursive: true, force: true }))

/** Stands in for a module of the real list: its stop takes as long as the device channel's. */
const slow = (name: string): DesktopModule => ({
  name,
  register: () => () => new Promise<void>((r) => setTimeout(r, QUIT_CLOSE_MS)),
})

describe('quitting starts ending the sessions at once', () => {
  it('in the real module order, stopAll starts at the quit, not after the modules stopped before it', async () => {
    const names = MODULES.map((m) => m.name)
    // The premise: modules after the sessions module stop before it.
    expect(names.indexOf('sessions')).toBeGreaterThanOrEqual(0)
    expect(names.indexOf('sessions')).toBeLessThan(names.length - 1)

    const real = LocalHost.prototype.stopAll
    const at: number[] = []
    const spy = jest.spyOn(LocalHost.prototype, 'stopAll').mockImplementation(function (
      this: LocalHost,
      deadlineMs?: number,
    ) {
      at.push(Date.now())
      return real.call(this, deadlineMs)
    })
    try {
      const running = await compose(
        { origin: 'https://grover.example.test', log: () => undefined, ports: createPorts() },
        names.map((n) => (n === 'sessions' ? createSessionsModule() : slow(n))),
      )
      const t0 = Date.now()
      // As shell/boot.ts: the quit is heard, then the modules stop in reverse order.
      app.emit('before-quit')
      await running.stop()
      const after = names.length - 1 - names.indexOf('sessions')
      expect(Date.now() - t0).toBeGreaterThanOrEqual(after * QUIT_CLOSE_MS - 50)
      expect(at).toHaveLength(1)
      const started = (at[0] ?? Infinity) - t0
      expect(started).toBeLessThan(100)
      expect(started + STOP_ALL_MS).toBeLessThan(QUIT_WAIT_MS)
    } finally {
      spy.mockRestore()
    }
  })
})
