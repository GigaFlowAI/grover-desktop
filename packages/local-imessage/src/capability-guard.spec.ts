import { IMESSAGE_SEND_METHOD } from '@grover/device-protocol'
import { partManifest, readyHolder } from './__fixtures__/manifests'
import { guardCall, manifestHolder, manifestOf } from './capability-guard'
import type { ChatReader } from './reader'
import type { Sender } from './send'
import { handleAnyLine } from './stdio'

// the device refuses too. A call whose capability is not
// ready in the part's own latest manifest gets the failure that manifest implies, runs nothing, and
// asks the launcher for a fresh manifest (`resend`). No chat.db is opened here: the reader and the
// sender are stubs that fail the test if anything reaches them.

const call = (name: string, id: number | string = 7) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: {} },
})
const send = { jsonrpc: '2.0', id: 8, method: IMESSAGE_SEND_METHOD, params: {} }

const touched: string[] = []
const reader = new Proxy({} as ChatReader, {
  get(_t, key) {
    touched.push(`reader.${String(key)}`)
    throw new Error('the reader must not be reached')
  },
})
const sender = {
  send: () => {
    touched.push('sender.send')
    throw new Error('the sender must not be reached')
  },
} as unknown as Sender

beforeEach(() => {
  touched.length = 0
})

describe('the device refuses a call its own manifest does not allow', () => {
  it('absent from the manifest (or no manifest yet): method_not_found, and resend', () => {
    expect(guardCall(null, 'rpc', call('list_conversations'))).toEqual({
      answer: { jsonrpc: '2.0', id: 7, error: { code: -32601, message: 'Method not found' } },
      resend: true,
    })
    const m = partManifest()
    delete m.capabilities['texts.send']
    expect(guardCall(m, 'send', send)).toMatchObject({ answer: { id: 8, error: { code: -32601 } } })
  })

  it('a capability turned off is not served either', () => {
    expect(guardCall(partManifest({ on: false }), 'rpc', call('read_conversation', 'a'))).toEqual({
      answer: { jsonrpc: '2.0', id: 'a', error: { code: -32601, message: 'Method not found' } },
      resend: true,
    })
  })

  it('a permission not granted is needs_permission naming it', () => {
    const m = partManifest()
    m.capabilities['texts.read']!.permissions = { full_disk_access: 'missing' }
    m.capabilities['texts.send']!.permissions = { automation_messages: 'unknown' }
    expect(guardCall(m, 'rpc', call('search_messages'))).toEqual({
      failure: { code: 'needs_permission', permission: 'full_disk_access' },
      resend: true,
    })
    // `unknown` (the prompt never shown) counts as not granted.
    expect(guardCall(m, 'send', send)).toEqual({
      failure: { code: 'needs_permission', permission: 'automation_messages' },
      resend: true,
    })
    // `set_exclusions` is texts.read's held name: it needs Full Disk Access too.
    expect(guardCall(m, 'rpc', call('set_exclusions'))).toMatchObject({
      failure: { code: 'needs_permission' },
    })
  })

  it('paused is device_paused', () => {
    expect(guardCall(partManifest({ paused: true }), 'rpc', call('changes_since'))).toEqual({
      failure: { code: 'device_paused' },
      resend: true,
    })
  })

  it('ready runs; initialize, ping and tools/list run under no capability', () => {
    expect(guardCall(partManifest(), 'rpc', call('list_conversations'))).toBeNull()
    expect(guardCall(partManifest(), 'send', send)).toBeNull()
    for (const method of ['initialize', 'ping', 'tools/list'])
      expect(guardCall(null, 'rpc', { jsonrpc: '2.0', id: 1, method })).toBeNull()
  })

  it('through the stdio envelope a refused call reaches neither the reader nor Messages', async () => {
    const paused = readyHolder(partManifest({ paused: true }))
    const read = JSON.stringify({ seq: 1, kind: 'rpc', message: call('list_conversations') })
    expect(await handleAnyLine(reader, sender, read, paused)).toEqual({
      seq: 1,
      failure: { code: 'device_paused' },
      resend: true,
    })
    const line = JSON.stringify({ seq: 2, kind: 'send', message: send })
    expect(await handleAnyLine(reader, sender, line, manifestHolder())).toMatchObject({
      seq: 2,
      answer: { error: { code: -32601 } },
      resend: true,
    })
    expect(touched).toEqual([])
  })

  it('the manifest envelope replaces the held one; an unreadable one is ignored', async () => {
    const h = manifestHolder()
    const set = (seq: number, manifest: unknown): Promise<unknown> =>
      handleAnyLine(reader, sender, JSON.stringify({ seq, kind: 'manifest', manifest }), h)
    expect(await set(1, partManifest())).toBeNull()
    expect(h.current()?.capabilities['texts.read']?.paused).toBe(false)
    expect(await set(2, partManifest({ paused: true }))).toBeNull()
    expect(h.current()?.capabilities['texts.read']?.paused).toBe(true)
    expect(await set(3, { v: 1, platform: 'plan9' })).toBeNull()
    expect(h.current()?.capabilities['texts.read']?.paused).toBe(true)
    expect(await set(4, partManifest())).toBeNull()
    expect(h.current()?.capabilities['texts.read']?.paused).toBe(false)
    expect(touched).toEqual([])
  })

  it('the part reads its own manifest as the server would: no browser.tabs, no via', () => {
    const m = partManifest() as unknown as { capabilities: Record<string, unknown> }
    const claimed = {
      ...m,
      capabilities: {
        ...m.capabilities,
        'browser.tabs': { version: 1, on: true, paused: false, permissions: {} },
      },
    }
    expect(Object.keys(manifestOf(claimed)?.capabilities ?? {}).sort()).toEqual([
      'texts.read',
      'texts.send',
      'texts.watch',
    ])
  })
})
