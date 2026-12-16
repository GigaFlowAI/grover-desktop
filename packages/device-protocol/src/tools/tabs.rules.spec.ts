import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { JsonValue } from '../json'
import {
  STEP_NOTICE_METHOD,
  TAB_NOTICE_METHOD,
  readTabNotice,
  stepNoticeSchema,
  stepNotificationSchema,
  tabNotificationSchema,
} from './tabs'

// the `tab` and `step` notifications, one shape for
// the desktop (strict send) and the server (tolerant read).
const FIXTURES = join(__dirname, '..', '..', 'fixtures')
const read = (p: string): { message: JsonValue } =>
  JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as { message: JsonValue }

const msg = (method: string, params: Record<string, JsonValue>): JsonValue => ({
  jsonrpc: '2.0',
  method,
  params,
})
const tab = (over: Record<string, JsonValue> = {}) =>
  msg(TAB_NOTICE_METHOD, {
    tab: 't1',
    state: 'open',
    title: 'Example listing',
    url: 'https://example.com/a',
    loading: false,
    ...over,
  })
const step = (over: Record<string, JsonValue> = {}) =>
  msg(STEP_NOTICE_METHOD, {
    tab: 't1',
    callId: 'c1',
    tool: 'click',
    state: 'started',
    summary: 'click e12',
    ...over,
  })

describe('Tab and step notices', () => {
  it('the 1.0 fixtures are notices the desktop may send, strictly', () => {
    expect(
      tabNotificationSchema.safeParse(read('1.0/up/grover-desktop/rpc-notification.json').message)
        .success,
    ).toBe(true)
    expect(
      stepNotificationSchema.safeParse(read('1.1/up/grover-desktop/rpc-step-finish.json').message)
        .success,
    ).toBe(true)
    expect(stepNoticeSchema.safeParse({ ...stepParams(), extra: 1 }).success).toBe(false)
  })

  it('a tab notice is read with its state, title and url; a known fail reason is kept', () => {
    expect(readTabNotice(tab())).toEqual({
      kind: 'tab',
      tab: 't1',
      state: 'open',
      title: 'Example listing',
      url: 'https://example.com/a',
    })
    expect(readTabNotice(tab({ state: 'failed', reason: 'pane_crashed' }))).toMatchObject({
      state: 'failed',
      reason: 'pane_crashed',
    })
  })

  it('a newer desktop’s extra field is stripped and an unknown reason dropped; the notice stays', () => {
    const n = readTabNotice(tab({ state: 'failed', reason: 'gpu_lost', zoom: 2 }))
    expect(n).toEqual({
      kind: 'tab',
      tab: 't1',
      state: 'failed',
      title: 'Example listing',
      url: 'https://example.com/a',
    })
  })

  it('a settled tab_finish carries its outcome; a 1.0 one without it still parses, unfinished', () => {
    expect(readTabNotice(read('1.1/up/grover-desktop/rpc-step-finish.json').message)).toEqual({
      kind: 'step',
      tab: 't1',
      callId: 'c2',
      tool: 'tab_finish',
      state: 'settled',
      summary: 'finish done: booked it',
      outcome: 'done',
    })
    const old = readTabNotice(
      step({ tool: 'tab_finish', state: 'settled', summary: 'finish done' }),
    )
    expect(old).toMatchObject({ kind: 'step', tool: 'tab_finish' })
    expect(old && 'outcome' in old).toBe(false)
  })

  it('an outcome counts only on a settled tab_finish, and an unknown one is dropped', () => {
    for (const over of [
      { tool: 'click', state: 'settled', outcome: 'done' },
      { tool: 'tab_finish', state: 'started', outcome: 'done' },
      { tool: 'tab_finish', state: 'settled', outcome: 'maybe' },
    ]) {
      const n = readTabNotice(step(over))
      expect(n).toMatchObject({ kind: 'step' })
      expect(n && 'outcome' in n).toBe(false)
    }
    expect(
      readTabNotice(step({ tool: 'tab_finish', state: 'settled', outcome: 'failed' })),
    ).toMatchObject({ outcome: 'failed' })
  })

  it('anything else is dropped whole: another method, a bad state, a missing field, an answer', () => {
    expect(readTabNotice(msg('notifications/grover/frame', { tab: 't1' }))).toBeNull()
    expect(readTabNotice(tab({ state: 'bored' }))).toBeNull()
    expect(readTabNotice(step({ callId: '' }))).toBeNull()
    expect(readTabNotice(msg(STEP_NOTICE_METHOD, { tab: 't1' }))).toBeNull()
    expect(readTabNotice({ jsonrpc: '2.0', id: 1, result: {} })).toBeNull()
    expect(readTabNotice(undefined)).toBeNull()
  })
})

function stepParams(): Record<string, JsonValue> {
  return { tab: 't1', callId: 'c1', tool: 'click', state: 'started', summary: 'click e12' }
}
