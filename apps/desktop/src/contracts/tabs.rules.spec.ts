import {
  ACT_TYPES,
  MAX_LIVE_TABS,
  actResultSchema,
  captureOptionsSchema,
  isAct,
  tabActionSchema,
  tabEventSchema,
  tabOpenInputSchema,
} from './tabs'

// the port's shapes.
describe('tab port shapes', () => {
  it('the live tab limit is 8', () => {
    expect(MAX_LIVE_TABS).toBe(8)
  })

  it('tab_open takes a title, an http(s) url and a profile', () => {
    expect(
      tabOpenInputSchema.safeParse({ title: 'Cart', url: 'https://shop.test/cart' }).success,
    ).toBe(true)
    expect(
      tabOpenInputSchema.safeParse({
        title: 'Cart',
        url: 'http://127.0.0.1:3000/',
        profile: 'ephemeral',
      }).success,
    ).toBe(true)
    expect(
      tabOpenInputSchema.safeParse({ title: 'Cart', url: 'https://x.test', profile: 'other' })
        .success,
    ).toBe(false)
  })

  it.each([
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,hi',
    'chrome://gpu',
    '//x.test',
    'https://',
    '',
  ])('tab_open refuses %j', (url) => {
    expect(tabOpenInputSchema.safeParse({ title: 'x', url }).success).toBe(false)
  })

  it('only click, type, select and press are acts (they carry proof)', () => {
    expect([...ACT_TYPES].sort()).toEqual(['click', 'press', 'select', 'type'])
    expect(isAct({ type: 'click', ref: 'e1' })).toBe(true)
    expect(isAct({ type: 'read' })).toBe(false)
    expect(isAct({ type: 'wait_for', text: 'x' })).toBe(false)
  })

  it('there is no evaluate action', () => {
    expect(tabActionSchema.safeParse({ type: 'evaluate', code: '1' }).success).toBe(false)
  })

  it.each(['1', 'e', 'x1', 'e1; drop', 'E1', 'e1234567'])(
    '%j is not an element ref',
    (ref) => {
      expect(tabActionSchema.safeParse({ type: 'click', ref }).success).toBe(false)
    },
  )

  it('a ref names an element of the last snapshot', () => {
    expect(tabActionSchema.safeParse({ type: 'click', ref: 'e12' }).success).toBe(true)
  })

  it('an act result is ok with the page, or a coded failure', () => {
    expect(
      actResultSchema.safeParse({ ok: true, url: 'https://x.test/', title: 'X' }).success,
    ).toBe(true)
    expect(actResultSchema.safeParse({ ok: false, code: 'stale_ref' }).success).toBe(true)
    expect(actResultSchema.safeParse({ ok: false, code: 'whatever' }).success).toBe(false)
  })

  it('capture asks for a quality, a width and a byte cap', () => {
    expect(
      captureOptionsSchema.safeParse({ quality: 70, maxWidth: 1600, maxBytes: 300_000 }).success,
    ).toBe(true)
    expect(
      captureOptionsSchema.safeParse({ quality: 0, maxWidth: 1600, maxBytes: 300_000 }).success,
    ).toBe(false)
    expect(captureOptionsSchema.safeParse({ quality: 70, maxWidth: 1600 }).success).toBe(false)
  })

  it('a tab event is a change, a close, or a failure with a reason', () => {
    expect(
      tabEventSchema.safeParse({ type: 'failed', id: 't1', reason: 'pane_crashed' }).success,
    ).toBe(true)
    expect(tabEventSchema.safeParse({ type: 'failed', id: 't1', reason: 'bored' }).success).toBe(
      false,
    )
    expect(tabEventSchema.safeParse({ type: 'closed', id: 't1' }).success).toBe(true)
  })
})

describe('wait_for takes exactly one condition', () => {
  it('none, or two, is refused by the port too', () => {
    expect(tabActionSchema.safeParse({ type: 'wait_for' }).success).toBe(false)
    expect(tabActionSchema.safeParse({ type: 'wait_for', text: 'a', ref: 'e1' }).success).toBe(
      false,
    )
    expect(tabActionSchema.safeParse({ type: 'wait_for', text: 'a' }).success).toBe(true)
  })
})
