import {
  DEVICE_LIMITS,
  LOCAL_FRAME_MAX,
  NOTIFY,
  TAB_TOOLS,
  TAB_TOOL_NAMES,
  deviceNotificationSchema,
  frameNoticeSchema,
  inboundMessageSchema,
  rpcRequestSchema,
  framesNotificationSchema,
  notificationFrame,
  proofSchema,
  rpcFrameSchema,
  stepNoticeSchema,
  tabNoticeSchema,
  toolAnswerSchema,
  toolCallResultSchema,
  toolsCallParamsSchema,
  toolsList,
} from './device'

// the tab tools and the
// messages. Behaviour (answering, limits, masking) is the device channel's; this is the shape it must keep.
const find = (name: string) => TAB_TOOLS.find((t) => t.name === name)

describe('the tab tools', () => {
  it('exactly the listed tools, no act and no evaluate', () => {
    expect([...TAB_TOOL_NAMES].sort()).toEqual(
      [
        'navigate',
        'read',
        'screenshot',
        'scroll',
        'snapshot',
        'tab_close',
        'tab_finish',
        'tab_list',
        'tab_open',
        'wait_for',
      ].sort(),
    )
    for (const n of ['click', 'type', 'select', 'press', 'evaluate'])
      expect(TAB_TOOL_NAMES).not.toContain(n)
  })

  it('every tool but tab_open, tab_list takes a tab id', () => {
    for (const t of TAB_TOOLS) {
      if (t.name === 'tab_open' || t.name === 'tab_list') continue
      expect(t.input.safeParse({}).success).toBe(false)
    }
    expect(find('read')?.input.safeParse({ tab: 't1', ref: 'e3' }).success).toBe(true)
  })

  it('navigate takes a url or a history step, not both and not neither', () => {
    const nav = find('navigate')!.input
    expect(nav.safeParse({ tab: 't1', url: 'https://x.test/' }).success).toBe(true)
    expect(nav.safeParse({ tab: 't1', history: 'back' }).success).toBe(true)
    expect(nav.safeParse({ tab: 't1' }).success).toBe(false)
    expect(nav.safeParse({ tab: 't1', url: 'https://x.test/', history: 'back' }).success).toBe(
      false,
    )
  })

  it('wait_for takes exactly one of text, ref or url', () => {
    const w = find('wait_for')!.input
    expect(w.safeParse({ tab: 't1', text: 'Done' }).success).toBe(true)
    expect(w.safeParse({ tab: 't1' }).success).toBe(false)
    expect(w.safeParse({ tab: 't1', text: 'a', ref: 'e1' }).success).toBe(false)
  })
})

describe('readOnlyHint is honest', () => {
  const hint = (n: string) => toolsList().find((t) => t.name === n)?.annotations.readOnlyHint

  it.each([
    'tab_open',
    'tab_list',
    'tab_finish',
    'tab_close',
    'navigate',
    'snapshot',
    'screenshot',
    'read',
    'scroll',
    'wait_for',
  ])('%s is read-only', (n) => expect(hint(n)).toBe(true))

  it('every listed tool is read-only; the acts are not listed', () => {
    expect(toolsList().every((t) => t.annotations.readOnlyHint)).toBe(true)
    for (const n of ['click', 'type', 'select', 'press']) expect(hint(n)).toBeUndefined()
  })

  it('tools/list gives each tool a name, a description and a JSON input schema', () => {
    for (const t of toolsList()) {
      expect(t.description.length).toBeGreaterThan(3)
      expect(t.inputSchema).toMatchObject({ type: 'object' })
    }
    expect(toolsList().find((t) => t.name === 'snapshot')?.inputSchema).toMatchObject({
      required: ['tab'],
    })
  })

  it('tools/call params are a tool name and arguments', () => {
    expect(toolsCallParamsSchema.parse({ name: 'snapshot' })).toEqual({
      name: 'snapshot',
      arguments: {},
    })
    expect(toolsCallParamsSchema.safeParse({ arguments: {} }).success).toBe(false)
  })
})

describe('an answer carries links and proof', () => {
  const side = { url: 'https://x.test/', title: 'X', jpeg: 'AAAA' }
  const proof = { before: side, after: side, diff: ['- a', '+ b'] }

  it('an act answer has links { label, href, id? } and a proof', () => {
    const a = { links: [{ label: 'Cart', href: 'https://shop.test/cart', id: 'c1' }], proof }
    expect(toolAnswerSchema.safeParse(a).success).toBe(true)
    expect(
      toolCallResultSchema.safeParse({
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: a,
      }).success,
    ).toBe(true)
  })

  it('a link must be https or an app path', () => {
    expect(
      toolAnswerSchema.safeParse({ links: [{ label: 'x', href: 'javascript:1' }] }).success,
    ).toBe(false)
    expect(
      toolAnswerSchema.safeParse({ links: [{ label: 'x', href: '//evil.test' }] }).success,
    ).toBe(false)
  })

  it('a read answers data and no proof', () => {
    expect(toolAnswerSchema.safeParse({ data: 'hello', links: [] }).success).toBe(true)
  })

  it('a diff over 200 lines, or a JPEG over 300 KB, is refused', () => {
    expect(
      proofSchema.safeParse({ ...proof, diff: Array.from({ length: 201 }, () => '+') }).success,
    ).toBe(false)
    const big = 'A'.repeat(Math.ceil((DEVICE_LIMITS.proofJpegMaxBytes + 3) / 3) * 4 + 4)
    expect(proofSchema.safeParse({ ...proof, after: { ...side, jpeg: big } }).success).toBe(false)
  })
})

describe('the messages', () => {
  it('a tab notice has an id, a state, the page and an optional failure reason', () => {
    const n = {
      tab: 't1',
      state: 'failed',
      title: 'X',
      url: 'https://x.test/',
      loading: false,
      reason: 'pane_crashed',
    }
    expect(tabNoticeSchema.safeParse(n).success).toBe(true)
    expect(tabNoticeSchema.safeParse({ ...n, reason: 'bored' }).success).toBe(false)
  })

  it('a step notice has the tool, the tab, a state and one short summary', () => {
    const n = {
      tab: 't1',
      callId: 'c1',
      tool: 'click',
      state: 'settled',
      summary: 'Clicked "Add to cart"',
    }
    expect(stepNoticeSchema.safeParse(n).success).toBe(true)
    expect(stepNoticeSchema.safeParse({ ...n, summary: 'x'.repeat(301) }).success).toBe(false)
    expect(stepNoticeSchema.safeParse({ ...n, html: '<p>' }).success).toBe(false)
  })

  it('a frame is a tab, a sequence number and a JPEG of at most 200 KB', () => {
    expect(frameNoticeSchema.safeParse({ tab: 't1', seq: 0, jpeg: 'AAAA' }).success).toBe(true)
    expect(frameNoticeSchema.safeParse({ tab: 't1', seq: -1, jpeg: 'AAAA' }).success).toBe(false)
    const over = 'A'.repeat(Math.ceil(DEVICE_LIMITS.frameJpegMaxBytes / 3) * 4 + 4)
    expect(frameNoticeSchema.safeParse({ tab: 't1', seq: 1, jpeg: over }).success).toBe(false)
  })

  it('frames { tab, fps } from the API; 0 stops, more than 2 is refused', () => {
    const msg = (fps: number) => ({
      jsonrpc: '2.0',
      method: NOTIFY.frames,
      params: { tab: 't1', fps },
    })
    expect(framesNotificationSchema.safeParse(msg(0)).success).toBe(true)
    expect(framesNotificationSchema.safeParse(msg(1)).success).toBe(true)
    expect(framesNotificationSchema.safeParse(msg(3)).success).toBe(false)
    expect(framesNotificationSchema.safeParse(msg(-1)).success).toBe(false)
  })

  it('notifications go up inside an rpc frame the shared schema accepts', () => {
    const message = {
      jsonrpc: '2.0' as const,
      method: NOTIFY.tab,
      params: { tab: 't1', state: 'open', title: 'X', url: 'https://x.test/', loading: true },
    }
    expect(deviceNotificationSchema.safeParse(message).success).toBe(true)
    const frame = notificationFrame(
      '0b6f6a54-2f4d-4f0e-8d54-6a1d7a6a3f10',
      deviceNotificationSchema.parse(message),
    )
    expect(rpcFrameSchema.safeParse(frame).success).toBe(true)
  })

  it('the answer limit is the socket frame limit, 2 MB', () => {
    expect(LOCAL_FRAME_MAX).toBe(2_000_000)
    expect(DEVICE_LIMITS.proofJpegMaxBytes * 2).toBeLessThan(LOCAL_FRAME_MAX)
  })

  it('4 concurrent calls and a 30 s step', () => {
    expect(DEVICE_LIMITS.concurrentCalls).toBe(4)
    expect(DEVICE_LIMITS.stepTimeoutMs).toBe(30_000)
  })

  it('at most 2 frames a second acting, 1 idle, at most 1280 px, quality 60', () => {
    expect(DEVICE_LIMITS).toMatchObject({
      framesPerSecondActing: 2,
      framesPerSecondIdle: 1,
      frameMaxWidth: 1280,
      frameQuality: 60,
    })
  })
})

describe('inbound messages', () => {
  it('a request has an id; notifications/initialized has none and is not a request', () => {
    const note = { jsonrpc: '2.0', method: 'notifications/initialized' }
    expect(inboundMessageSchema.safeParse(note).success).toBe(true)
    expect(rpcRequestSchema.safeParse(note).success).toBe(false)
    expect(inboundMessageSchema.safeParse({ jsonrpc: '2.0', id: 1, method: 'ping' }).success).toBe(
      true,
    )
  })
})
