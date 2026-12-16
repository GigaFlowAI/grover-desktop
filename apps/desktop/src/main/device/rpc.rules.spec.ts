import { METHOD_NOT_FOUND, TAB_TOOL_NAMES } from '../../contracts/device'
import { rig, type Rig } from './testing'

let r: Rig | undefined
afterEach(async () => {
  await r?.close()
  r = undefined
})
const ready = async (): Promise<Rig> => {
  r = await rig()
  await r.pair()
  return r
}
const msg = (o: Awaited<ReturnType<Rig['socket']['call']>>): Record<string, unknown> =>
  (o as { message: Record<string, unknown> }).message

describe('the relayed MCP methods, for tab tools only', () => {
  it('initialize names the server and echoes the protocol version', async () => {
    const { socket } = await ready()
    const m = msg(await socket.call('initialize', { protocolVersion: '2025-03-26' }))
    expect(m['result']).toMatchObject({
      protocolVersion: '2025-03-26',
      serverInfo: { name: 'grover-desktop', version: '0.1.0' },
    })
  })

  it('a started step never carries typed text, even for a ref not yet known as secret', async () => {
    const { socket } = await ready()
    await socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: 'https://shop.example/cart' },
    })
    await socket.call('tools/call', {
      name: 'type',
      arguments: { tab: 't1', ref: 'e1', text: 'hunter2' },
    })
    expect(JSON.stringify(socket.notifications)).not.toContain('hunter2')
  })

  it('ping answers an empty result', async () => {
    const { socket } = await ready()
    expect(msg(await socket.call('ping'))['result']).toEqual({})
  })

  it('tools/list is the tab tools and only those', async () => {
    const { socket } = await ready()
    const m = msg(await socket.call('tools/list')) as { result: { tools: { name: string }[] } }
    expect(m.result.tools.map((t) => t.name).sort()).toEqual([...TAB_TOOL_NAMES].sort())
  })

  it('any other method is method_not_found', async () => {
    const { socket } = await ready()
    for (const method of [
      'resources/list',
      'prompts/list',
      'tools/evaluate',
      'sampling/createMessage',
    ]) {
      expect(msg(await socket.call(method))['error']).toMatchObject({
        code: METHOD_NOT_FOUND,
        message: 'method_not_found',
      })
    }
  })

  it('tools/call of a tool that is not a tab tool is a refusal, not a run', async () => {
    const { socket } = await ready()
    const m = msg(await socket.call('tools/call', { name: 'evaluate', arguments: {} }))
    expect(JSON.stringify(m)).toContain('unknown_tool')
  })

  it('a notification (no id) gets no reply', async () => {
    const { socket } = await ready()
    socket.notify('notifications/initialized')
    expect(msg(await socket.call('ping'))['result']).toEqual({})
    expect(socket.rejected).toEqual([])
  })
})

describe('tools/list is honest about readOnlyHint', () => {
  it('reads are true, click, type, select and press are false', async () => {
    const { socket } = await ready()
    const m = msg(await socket.call('tools/list')) as {
      result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] }
    }
    const hints = Object.fromEntries(
      m.result.tools.map((t) => [t.name, t.annotations.readOnlyHint]),
    )
    expect(hints).toEqual({
      tab_open: true,
      tab_list: true,
      tab_finish: true,
      tab_close: true,
      navigate: true,
      snapshot: true,
      screenshot: true,
      read: true,
      scroll: true,
      wait_for: true,
      click: false,
      type: false,
      select: false,
      press: false,
    })
  })

  it('the hello carries the same list', async () => {
    const { socket } = await ready()
    expect(socket.hellos[0]?.tools).toHaveLength(14)
  })
})
