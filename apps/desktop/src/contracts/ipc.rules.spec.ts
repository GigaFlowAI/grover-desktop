import { z } from 'zod'
import {
  allowMainFrameOf,
  allowNobody,
  callChannel,
  channelName,
  handle,
  parseChannelName,
  parseEvent,
  type ChannelName,
  type IpcSender,
} from './ipc'
import { BRIDGE_CHANNELS, BRIDGE_EVENTS } from './bridge'

// channel names, the sender check, parsing both ways.
const APP = 'https://app.example.test'
const main: IpcSender = { url: `${APP}/canvas`, isMainFrame: true }
const schema = {
  args: z.strictObject({ n: z.number() }),
  answer: z.strictObject({ twice: z.number() }),
}
const ch = channelName('demo', 'twice', 1)

describe('channel names', () => {
  it('a channel is grover:<area>.<method>@<major>', () => {
    expect(channelName('tabs', 'show', 1)).toBe('grover:tabs.show@1')
    expect(parseChannelName('grover:tabs.show@2')).toEqual({
      area: 'tabs',
      method: 'show',
      major: 2,
    })
  })

  it.each([
    'tabs.show@1',
    'grover:tabs.show',
    'grover:tabs.show@0',
    'grover:Tabs.show@1',
    'grover:tabs:show@1',
    'grover:tabs.show@1 ',
  ])('%j is not a channel name', (bad) => {
    expect(parseChannelName(bad)).toBeNull()
  })

  it('channelName refuses a part that would break the shape', () => {
    expect(() => channelName('Tabs', 'show', 1)).toThrow()
    expect(() => channelName('tabs', 'show', 0)).toThrow()
  })

  it('every bridge channel and event is named by the rule, at major 1, once', () => {
    const names = [
      ...Object.values(BRIDGE_CHANNELS).map((c) => c.channel),
      ...Object.values(BRIDGE_EVENTS).map((e) => e.channel),
    ]
    expect(new Set(names).size).toBe(names.length)
    for (const n of names) expect(parseChannelName(n)?.major).toBe(1)
  })
})

describe('handle parses both ways and never throws', () => {
  const calls: unknown[] = []
  const h = handle(ch, allowMainFrameOf(APP), schema, (a) => (calls.push(a), { twice: a.n * 2 }))

  it('a good call answers with the parsed value', async () => {
    expect(await h(main, { n: 2 })).toEqual({ twice: 4 })
  })

  it.each([undefined, null, 'x', { n: '2' }, { n: 2, extra: 1 }, []])(
    'arguments %j answer { code: invalid } and the handler never runs',
    async (raw) => {
      calls.length = 0
      expect(await h(main, raw)).toEqual({ code: 'invalid' })
      expect(calls).toEqual([])
    },
  )

  it('a throwing handler answers invalid, not a throw', async () => {
    const boom = handle(ch, allowMainFrameOf(APP), schema, () => {
      throw new Error('x')
    })
    expect(await boom(main, { n: 1 })).toEqual({ code: 'invalid' })
  })

  it('an answer that breaks its schema is invalid, never sent', async () => {
    const bad = handle(
      ch,
      allowMainFrameOf(APP),
      schema,
      () => ({ twice: 'no' }) as unknown as { twice: number },
    )
    expect(await bad(main, { n: 1 })).toEqual({ code: 'invalid' })
  })

  it('a handler may answer not_found itself', async () => {
    const gone = handle(ch, allowMainFrameOf(APP), schema, () => ({ code: 'not_found' as const }))
    expect(await gone(main, { n: 1 })).toEqual({ code: 'not_found' })
  })

  it('no bridge channel answers an object with a code key', () => {
    for (const c of Object.values(BRIDGE_CHANNELS))
      expect(c.schema.answer.safeParse({ code: 'invalid' }).success).toBe(false)
  })
})

describe('handle checks the sender before anything else', () => {
  const seen: [string, ChannelName][] = []
  const run = (sender: IpcSender, allow = allowMainFrameOf(APP)) => {
    let ran = false
    const h = handle(
      ch,
      allow,
      schema,
      (a) => ((ran = true), { twice: a.n }),
      (e, c) => seen.push([e, c]),
    )
    return h(sender, { n: 1 }).then((out) => ({ out, ran }))
  }

  it.each([
    ['a tab view on another origin', { url: 'https://shop.example.test/cart', isMainFrame: true }],
    ['an iframe inside the app', { url: `${APP}/embed`, isMainFrame: false }],
    [
      'the app origin with another port',
      { url: 'https://app.example.test:8443/', isMainFrame: true },
    ],
    ['a look-alike host', { url: 'https://app.example.test.evil.example/', isMainFrame: true }],
    ['an unparseable url', { url: 'not a url', isMainFrame: true }],
    ['about:blank', { url: 'about:blank', isMainFrame: true }],
  ])('%s is refused origin, logged, and the handler never runs', async (_name, sender) => {
    seen.length = 0
    const { out, ran } = await run(sender)
    expect(out).toEqual({ code: 'origin' })
    expect(ran).toBe(false)
    expect(seen).toEqual([['origin', ch]])
  })

  it('the app main frame is allowed, with or without a path or query', async () => {
    expect((await run({ url: `${APP}/a/b?c=d#e`, isMainFrame: true })).ran).toBe(true)
  })

  it('allowNobody refuses everyone, and a refused call is not parsed (bad arguments still say origin)', async () => {
    const h = handle(ch, allowNobody, schema, () => ({ twice: 0 }))
    expect(await h(main, 'garbage')).toEqual({ code: 'origin' })
  })
})

describe('the renderer side parses too', () => {
  const host = handle(ch, allowMainFrameOf(APP), schema, (a) => ({ twice: a.n * 2 }))
  const invoke = (_c: ChannelName, raw: unknown): Promise<unknown> => host(main, raw)

  it('callChannel returns the parsed answer', async () => {
    expect(await callChannel(invoke, ch, schema, { n: 3 })).toEqual({ twice: 6 })
  })

  it('callChannel refuses bad arguments before they leave', async () => {
    const sent: unknown[] = []
    const out = await callChannel(
      (_c, raw) => (sent.push(raw), Promise.resolve(null)),
      ch,
      schema,
      { n: 'x' } as never,
    )
    expect(out).toEqual({ code: 'invalid' })
    expect(sent).toEqual([])
  })

  it('a transport that rejects, or an answer that does not parse, is invalid', async () => {
    expect(
      await callChannel(() => Promise.reject(new Error('gone')), ch, schema, { n: 1 }),
    ).toEqual({ code: 'invalid' })
    expect(await callChannel(() => Promise.resolve({ twice: 'x' }), ch, schema, { n: 1 })).toEqual({
      code: 'invalid',
    })
  })

  it('an error answer passes through as it is', async () => {
    expect(
      await callChannel(() => Promise.resolve({ code: 'origin' }), ch, schema, { n: 1 }),
    ).toEqual({ code: 'origin' })
  })

  it('a pushed event that does not parse never reaches the page', () => {
    const payload = BRIDGE_EVENTS.tabsChanged.payload
    expect(
      parseEvent(payload, [
        { id: 't1', title: 'a', url: 'https://x.test/', loading: false, shown: false },
      ]),
    ).toHaveLength(1)
    expect(parseEvent(payload, [{ id: 't1', secret: 'token' }])).toBeNull()
  })
})

describe('a failing allow or logger never throws across the boundary', () => {
  it('a throwing allow answers origin; a throwing logger changes nothing', async () => {
    const boom = (): never => {
      throw new Error('x')
    }
    expect(await handle(ch, boom, schema, () => ({ twice: 0 }))(main, { n: 1 })).toEqual({
      code: 'origin',
    })
    expect(
      await handle(ch, allowMainFrameOf(APP), schema, () => ({ twice: 2 }), boom)(main, { n: 'x' }),
    ).toEqual({ code: 'invalid' })
  })
})
