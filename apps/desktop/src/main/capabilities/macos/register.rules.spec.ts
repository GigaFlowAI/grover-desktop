import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { MESSAGES_PART_ID } from '@grover/device-protocol'
import { FLAVOURS } from '../../../../build/flavour.cjs'
import { loginItems, PART_SERVICE, type LoginItemApi } from './login-item'

// the Messages part is registered with `loginItemService`
// (SMAppService), so launchd starts it as its own responsible process; the browser part never
// starts it itself. (Whether launchd really makes it responsible is the first deferred real-Mac
// check, recorded in status/phases/015.md.)

function recorder(): LoginItemApi & {
  calls: Parameters<LoginItemApi['setLoginItemSettings']>[0][]
} {
  const calls: Parameters<LoginItemApi['setLoginItemSettings']>[0][] = []
  return { calls, setLoginItemSettings: (s) => void calls.push(s) }
}

describe('registered with loginItemService, never spawned', () => {
  it('register and unregister name the part by its bundle id as a login item service', () => {
    const api = recorder()
    const items = loginItems(api)
    items.registerPart()
    items.unregisterPart()
    expect(api.calls).toEqual([
      { openAtLogin: true, type: 'loginItemService', serviceName: MESSAGES_PART_ID },
      { openAtLogin: false, type: 'loginItemService', serviceName: MESSAGES_PART_ID },
    ])
    expect(PART_SERVICE.serviceName).toBe('ai.trygrover.desktop.messages')
  })

  it('the dev app registers the dev part by its own bundle id', () => {
    const api = recorder()
    loginItems(api, FLAVOURS.dev.messagesBundleId).registerPart()
    expect(api.calls).toEqual([
      {
        openAtLogin: true,
        type: 'loginItemService',
        serviceName: 'ai.trygrover.desktop.dev.messages',
      },
    ])
    expect(FLAVOURS.release.messagesBundleId).toBe(MESSAGES_PART_ID)
    const provider = readFileSync(join(__dirname, 'provider.ts'), 'utf8')
    expect(provider).toContain('loginItems(app, flavour.messagesBundleId)')
  })

  it('the app itself opens at login with the plain setting (no service)', () => {
    const api = recorder()
    loginItems(api).openAppAtLogin()
    expect(api.calls).toEqual([{ openAtLogin: true }])
  })

  it('nothing under capabilities/macos/ starts a process', () => {
    const files = readdirSync(__dirname).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
    const bad = files.filter((f) =>
      /child_process|utilityProcess|\bspawn\(|\bfork\(|\bexecFile\(|shell\.openPath|openExternal/.test(
        readFileSync(join(__dirname, f), 'utf8'),
      ),
    )
    expect(bad).toEqual([])
  })
})
