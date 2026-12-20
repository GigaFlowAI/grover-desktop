import { TAB_TOOLS, toolCallResultSchema } from '../../contracts/device'
import type { TabsPort } from '../../contracts/tabs'
import { fakeTabs } from '../../fakes'
import { createTools } from './tools'
import { CART, CART_URL, rig, type Rig } from './testing'

let r: Rig | undefined
afterEach(async () => {
  await r?.close()
  r = undefined
})

const setup = (wrap: (t: TabsPort) => Partial<TabsPort> = () => ({})) => {
  const tabs = fakeTabs({ [CART_URL]: CART })
  const log = jest.fn()
  const port: TabsPort = Object.assign(Object.create(tabs) as TabsPort, wrap(tabs))
  const tools = createTools({ tabs: port, log })
  const open = async (): Promise<string> => {
    const o = await tools.call('tab_open', { title: 'Cart', url: CART_URL })
    const tab = JSON.parse(o.result.structuredContent?.data ?? '{}').tab as string
    await tools.call('snapshot', { tab })
    return tab
  }
  return { tabs, tools, log, open }
}

describe('the tab tools', () => {
  it('tab_open returns the tab id; there is no evaluate', async () => {
    const { tools } = setup()
    const o = await tools.call('tab_open', { title: 'Cart', url: CART_URL })
    expect(JSON.parse(o.result.structuredContent?.data ?? '{}')).toEqual({ tab: 't1' })
    const e = await tools.call('evaluate', { tab: 't1', expression: '1' })
    expect(e.result.isError).toBe(true)
    expect(e.code).toBe('unknown_tool')
  })

  it('every listed tool runs on a tab and answers in the contract’s shape', async () => {
    const { tools, open } = setup()
    const tab = await open()
    const calls: [string, Record<string, unknown>][] = [
      ['tab_list', {}],
      ['snapshot', { tab }],
      ['screenshot', { tab }],
      ['read', { tab }],
      ['scroll', { tab, to: 'down' }],
      ['wait_for', { tab, text: 'Cart' }],
      ['navigate', { tab, url: CART_URL }],
      ['navigate', { tab, history: 'reload' }],
      ['tab_finish', { tab, outcome: 'done', summary: 'done' }],
      ['tab_close', { tab }],
    ]
    for (const [name, args] of calls) {
      const out = await tools.call(name, args)
      expect(toolCallResultSchema.safeParse(out.result).success).toBe(true)
      expect([name, out.result.isError ?? false]).toEqual([name, false])
    }
    for (const act of ['click', 'type', 'select', 'press'])
      expect(TAB_TOOLS.map((t) => t.name)).not.toContain(act)
  })

  it('bad arguments are `invalid`, and a tab that is not there is `not_found`', async () => {
    const { tools } = setup()
    expect((await tools.call('scroll', { tab: 't1' })).code).toBe('invalid')
    expect((await tools.call('snapshot', { tab: 'nope' })).code).toBe('not_found')
    expect((await tools.call('tab_open', { title: 'x', url: 'file:///etc/passwd' })).code).toBe(
      'invalid',
    )
  })
})

describe('reads only', () => {
  it('reads answer with no proof', async () => {
    const { tools, open } = setup()
    const tab = await open()
    for (const [name, args] of [
      ['read', { tab }],
      ['snapshot', { tab }],
      ['screenshot', { tab }],
      ['scroll', { tab, to: 'top' }],
    ] as const) {
      expect((await tools.call(name, args)).result.structuredContent?.proof).toBeUndefined()
    }
  })

  it('an act is an unknown tool and sends no input', async () => {
    const { tools, tabs, open } = setup()
    const tab = await open()
    const inputsBefore = tabs.inputs.length
    for (const [name, args] of [
      ['click', { tab, ref: 'e2' }],
      ['type', { tab, ref: 'e1', text: 'x' }],
      ['select', { tab, ref: 'e2', value: 'm' }],
      ['press', { tab, key: 'Enter' }],
    ] as const) {
      const out = await tools.call(name, args)
      expect([name, out.code]).toEqual([name, 'unknown_tool'])
    }
    expect(tabs.inputs).toHaveLength(inputsBefore)
  })
})

describe('a stale ref is refused', () => {
  it('after a navigation the old ref is stale_ref and nothing is sent', async () => {
    const { tools, tabs, open } = setup()
    const tab = await open()
    await tools.call('navigate', { tab, history: 'reload' }) // every ref is stale now
    const inputsBefore = tabs.inputs.length
    const out = await tools.call('read', { tab, ref: 'e2' })
    expect(out.result.isError).toBe(true)
    expect(out.code).toBe('stale_ref')
    expect(out.result.structuredContent).toBeUndefined()
    expect(tabs.inputs).toHaveLength(inputsBefore)
  })

  it('a tab id nobody opened is not_found, with no input and no idle timer', async () => {
    const { tools, tabs } = setup()
    const out = await tools.call('read', { tab: 'nope', ref: 'e2' })
    expect(out.code).toBe('not_found')
    expect(tabs.inputs).toHaveLength(0)
  })

  it('a ref never seen in a snapshot is stale_ref too', async () => {
    const { tools, tabs, open } = setup()
    const tab = await open()
    const inputsBefore = tabs.inputs.length
    expect((await tools.call('read', { tab, ref: 'e77' })).code).toBe('stale_ref')
    expect(tabs.inputs).toHaveLength(inputsBefore)
  })
})

describe('masking is before anything leaves', () => {
  it('the snapshot a person’s Grover reads has the value masked', async () => {
    const { tools, open } = setup((tabs) => ({
      snapshot: async (id: string) => {
        const s = await tabs.snapshot(id)
        return s.ok
          ? { ...s, lines: ['- textbox "Password" [ref=e1]: hunter2', ...s.lines.slice(2)] }
          : s
      },
    }))
    const tab = await open()
    const out = await tools.call('snapshot', { tab })
    expect(out.result.structuredContent?.data).toContain('[ref=e1]: •••')
    expect(JSON.stringify(out.result)).not.toContain('hunter2')
  })
})

describe('the tools over the socket', () => {
  it('tools/call tab_open, snapshot and read over the device socket', async () => {
    r = await rig()
    await r.pair()
    const open = await r.socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: CART_URL },
    })
    expect(open.kind).toBe('answer')
    const snap = await r.socket.call('tools/call', { name: 'snapshot', arguments: { tab: 't1' } })
    expect(JSON.stringify(snap)).toContain('Add Apple')
    const read = await r.socket.call('tools/call', {
      name: 'read',
      arguments: { tab: 't1', ref: 'e2' },
    })
    if (read.kind !== 'answer') throw new Error('read was not answered')
    const result = read.message.result
    expect(toolCallResultSchema.parse(result).structuredContent?.proof).toBeUndefined()
    expect(r.socket.rejected).toEqual([])
  })
})
