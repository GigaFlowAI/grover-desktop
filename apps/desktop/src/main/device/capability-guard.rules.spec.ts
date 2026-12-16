import type { Manifest } from '@grover/device-protocol'
import { guardMessage } from './capability-guard'
import { CART_URL, rig, tabsManifest, type Rig } from './testing'

// the desktop refuses a call its own manifest
// doesn't allow, runs nothing, and sends its manifest again. The server refuses first; this is the
// second wall.

const call = (name: string) => ({
  jsonrpc: '2.0',
  id: 3,
  method: 'tools/call',
  params: { name, arguments: {} },
})

describe('the desktop guards its own calls', () => {
  it('absent or off answers method_not_found; paused is device_paused', () => {
    const none = tabsManifest({ capabilities: {} })
    expect(guardMessage(none, call('tab_open'))).toEqual({
      kind: 'answer',
      message: { jsonrpc: '2.0', id: 3, error: { code: -32601, message: 'Method not found' } },
    })
    const off = tabsManifest()
    off.capabilities['browser.tabs']!.on = false
    expect(guardMessage(off, call('snapshot'))).toMatchObject({ kind: 'answer' })
    const paused = tabsManifest()
    paused.capabilities['browser.tabs']!.paused = true
    expect(guardMessage(paused, call('click'))).toEqual({
      kind: 'failure',
      failure: { code: 'device_paused' },
    })
  })

  it("a capability run via the Messages part is not the host's to answer", () => {
    const host: Manifest = {
      ...tabsManifest({ platform: 'macos', osVersion: '15.2' }),
      capabilities: {
        'texts.read': {
          version: 1,
          on: true,
          paused: false,
          permissions: { full_disk_access: 'granted' },
          via: 'imessage',
        },
      },
    }
    expect(guardMessage(host, call('list_conversations'))).toMatchObject({
      kind: 'answer',
      message: { error: { code: -32601 } },
    })
  })

  it('a missing permission is needs_permission naming it', () => {
    const m: Manifest = {
      ...tabsManifest({ platform: 'macos', osVersion: '15.2' }),
      capabilities: {
        'texts.read': {
          version: 1,
          on: true,
          paused: false,
          permissions: { full_disk_access: 'missing' },
        },
      },
    }
    expect(guardMessage(m, call('read_conversation'))).toEqual({
      kind: 'failure',
      failure: { code: 'needs_permission', permission: 'full_disk_access' },
    })
  })

  it('initialize, ping and tools/list run under no capability', () => {
    for (const method of ['initialize', 'ping', 'tools/list'])
      expect(
        guardMessage(tabsManifest({ capabilities: {} }), { jsonrpc: '2.0', id: 1, method }),
      ).toBeNull()
  })

  describe('through the socket', () => {
    let r: Rig | undefined
    afterEach(async () => {
      await r?.close()
      r = undefined
    })

    it('a refused call opens no tab and the manifest is sent again', async () => {
      let paused = false
      const listeners = new Set<() => void>()
      r = await rig({
        manifest: () => {
          const m = tabsManifest()
          m.capabilities['browser.tabs']!.paused = paused
          return m
        },
        onManifest: (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
      })
      await r.pair()
      paused = true
      const out = await r.socket.call('tools/call', {
        name: 'tab_open',
        arguments: { title: 'Cart', url: CART_URL },
      })
      expect(out).toEqual({ kind: 'failure', failure: { code: 'device_paused' } })
      expect(await r.tabs.list()).toEqual([])
      const end = Date.now() + 3000
      while (r.socket.manifests.length === 0 && Date.now() < end)
        await new Promise((res) => setTimeout(res, 20))
      expect(r.socket.manifests.at(-1)?.capabilities['browser.tabs']?.paused).toBe(true)
      // Resumed: the provider says so, the manifest goes up, and the call runs.
      paused = false
      listeners.forEach((l) => l())
      const ok = await r.socket.call('tools/call', {
        name: 'tab_open',
        arguments: { title: 'Cart', url: CART_URL },
      })
      expect(ok.kind).toBe('answer')
    })
  })
})
