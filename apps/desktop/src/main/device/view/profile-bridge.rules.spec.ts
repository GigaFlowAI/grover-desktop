import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BRIDGE_CHANNELS, type ProfileSite } from '../../../contracts/bridge'
import type { IpcSender } from '../../../contracts/ipc'
import { fakeBridgeHost, fakeCanvasTab, fakeTabs } from '../../../fakes'
import { createSetup } from '../../setup/setup'
import { createBridge } from '../../shell/bridge-handlers'
import { APP_PARTITION, HOST_PARTITION } from '../../tabs/partitions'
import { createProfileBridge, memoryProfileJar, siteOfDomain } from './profile-bridge'

// `profile@1` lists and clears what this computer keeps for
// Grover's view and the work tabs, the `me` partition (`persist:grover-tabs-me`). Host
// names only: no cookie name or value ever crosses the bridge. The app's own partition
// (`persist:grover-app`) is never read or cleared.

const ORIGIN = 'https://app.example.test'
const main: IpcSender = { url: `${ORIGIN}/account`, isMainFrame: true }

function rig() {
  const jar = memoryProfileJar()
  jar.put(HOST_PARTITION, '.github.com', 'user_session', 'SECRET-GH')
  jar.put(HOST_PARTITION, 'mail.google.com', 'SID', 'SECRET-G1')
  jar.put(HOST_PARTITION, '.google.com', 'NID', 'SECRET-G2')
  jar.put(HOST_PARTITION, '.bbc.co.uk', 'ckns', 'SECRET-BBC')
  jar.put(APP_PARTITION, '.app.example.test', 'grover_session', 'SECRET-APP')
  const bridge = createBridge({
    origin: ORIGIN,
    tabs: fakeTabs(),
    shellVersion: '1.2.3',
    platform: 'linux',
    device: () => ({ paired: false, connected: false }),
    setup: createSetup({
      origin: ORIGIN,
      device: () => null,
      texts: () => null,
      openExternal: () => Promise.resolve(),
      log: () => undefined,
    }),
    profile: createProfileBridge(jar),
    canvas: fakeCanvasTab(ORIGIN),
    placement: {
      viewport: () => ({ width: 1280, height: 800 }),
      zoom: () => 1,
      offset: () => ({ x: 0, y: 0 }),
      nextFrame: (fn) => {
        const t = setTimeout(fn, 0)
        return () => clearTimeout(t)
      },
    },
  })
  const call = (k: 'profileList' | 'profileClear', raw: unknown, sender = main) =>
    bridge.handlers[BRIDGE_CHANNELS[k].channel]?.(sender, raw)
  const names = (p: string): string[] => (jar.cookies.get(p) ?? []).map((c) => c.name).sort()
  return { jar, call, names }
}

describe('list answers host names only', () => {
  it('the registrable sites with cookies in `me`, sorted, once each', async () => {
    const r = rig()
    expect(await r.call('profileList', undefined)).toEqual([
      { site: 'bbc.co.uk' },
      { site: 'github.com' },
      { site: 'google.com' },
    ])
  })

  it('no cookie name or value crosses, and nothing of the app’s partition', async () => {
    const text = JSON.stringify(await rig().call('profileList', undefined))
    for (const secret of ['SECRET', 'user_session', 'SID', 'NID', 'grover_session', 'example.test'])
      expect(text).not.toContain(secret)
    const answer = (await rig().call('profileList', undefined)) as ProfileSite[]
    for (const row of answer) expect(Object.keys(row)).toEqual(['site'])
  })

  it('a cookie domain maps to its registrable host', () => {
    expect(siteOfDomain('.mail.github.com')).toBe('github.com')
    expect(siteOfDomain('www.bbc.co.uk')).toBe('bbc.co.uk')
    expect(siteOfDomain('localhost')).toBe('localhost')
    expect(siteOfDomain('127.0.0.1')).toBe('127.0.0.1')
    expect(siteOfDomain('[::1]')).toBeNull()
  })
})

describe('clear one site or all', () => {
  it('clear(site) removes that site’s cookies and storage (its subdomains too) only', async () => {
    const r = rig()
    expect(await r.call('profileClear', { site: 'google.com' })).toBeNull()
    expect(r.names(HOST_PARTITION)).toEqual(['ckns', 'user_session'])
    expect([...(r.jar.storage.get(HOST_PARTITION) ?? [])].sort()).toEqual([
      'bbc.co.uk',
      'github.com',
    ])
    expect(await r.call('profileList', undefined)).toEqual([
      { site: 'bbc.co.uk' },
      { site: 'github.com' },
    ])
  })

  it('clear() with no site empties `me`', async () => {
    const r = rig()
    expect(await r.call('profileClear', {})).toBeNull()
    expect(r.names(HOST_PARTITION)).toEqual([])
    expect(r.jar.storage.has(HOST_PARTITION)).toBe(false)
    expect(await r.call('profileList', undefined)).toEqual([])
  })

  it('never the app’s partition, whatever is cleared', async () => {
    const r = rig()
    await r.call('profileClear', { site: 'example.test' })
    await r.call('profileClear', { site: 'app.example.test' })
    await r.call('profileClear', {})
    expect(r.names(APP_PARTITION)).toEqual(['grover_session'])
  })

  it('a site that is not a host name is refused before anything is cleared', async () => {
    const r = rig()
    for (const site of ['https://github.com', 'github.com/x', '*', '']) {
      expect(await r.call('profileClear', { site })).toEqual({ code: 'invalid' })
    }
    expect(await r.call('profileClear', { site: 'github.com', extra: 1 })).toEqual({
      code: 'invalid',
    })
    expect(r.names(HOST_PARTITION)).toHaveLength(4)
  })

  it('the main view’s top frame only; a tab view or an iframe changes nothing', async () => {
    const r = rig()
    const tab: IpcSender = { url: 'https://github.com/', isMainFrame: true }
    const iframe: IpcSender = { url: `${ORIGIN}/embed`, isMainFrame: false }
    for (const sender of [tab, iframe]) {
      expect(await r.call('profileList', undefined, sender)).toEqual({ code: 'origin' })
      expect(await r.call('profileClear', {}, sender)).toEqual({ code: 'origin' })
    }
    expect(r.names(HOST_PARTITION)).toHaveLength(4)
  })
})

describe('the page’s window.groverDesktop.profile', () => {
  it('list and clear through the page, rejecting a bad site with a BridgeError', async () => {
    const jar = memoryProfileJar()
    jar.put(HOST_PARTITION, '.github.com', 'sid', 'v')
    const d = fakeBridgeHost({ profile: createProfileBridge(jar) }).desktop()
    expect(d.supports('profile@1')).toBe(true)
    await expect(d.profile.list()).resolves.toEqual([{ site: 'github.com' }])
    await expect(d.profile.clear('not a host')).rejects.toEqual({ code: 'invalid' })
    await d.profile.clear('github.com')
    await expect(d.profile.list()).resolves.toEqual([])
  })
})

describe('the Electron side reads the `me` partition only', () => {
  const read = (f: string): string => readFileSync(join(__dirname, f), 'utf8')
  it('the bridge is fixed to `persist:grover-tabs-me`; no file names the app’s', () => {
    expect(read('profile-bridge.ts')).toMatch(/const partition = HOST_PARTITION/)
    for (const f of ['profile-bridge.ts', 'electron-cookies.ts']) {
      expect(read(f)).not.toContain('persist:grover-app')
      expect(read(f)).not.toContain('APP_PARTITION')
    }
  })

  it('the Electron jar hands on domains only', () => {
    const domains = /async domains\(partition\) \{([\s\S]*?)\n {2}\}/.exec(
      read('electron-cookies.ts'),
    )?.[1]
    expect(domains).toMatch(/c\.domain/)
    expect(domains).not.toMatch(/c\.(name|value)/)
  })
})
