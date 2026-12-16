import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { CAPABILITIES, capabilityOfMethod, capabilityOfTool } from '../capabilities'
import type { JsonValue } from '../json'
import { TAB_TOOL_NAMES } from './tabs'
import {
  VIEW_ANSWERS,
  VIEW_INPUTS,
  VIEW_METHODS,
  isViewMethod,
  readViewAnswer,
  viewResult,
  type ViewMethod,
} from './view'

// the view host's methods. The 1.3
// fixtures are the calls the API sends and the answers the desktop gives; the API's fake device
// and the desktop's handler both read them (as files).

const FIXTURES = join(__dirname, '..', '..', 'fixtures', '1.3')
const read = (p: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as Record<string, unknown>
const nameOf = (m: ViewMethod): string => m.replace('view_', 'view-').replace(/_/g, '-')
const call = (m: ViewMethod) =>
  (read(`down/rpc-${nameOf(m)}.json`)['message'] as { params: { name: string; arguments: object } })
    .params
const result = (file: string) =>
  (read(`up/grover-desktop/${file}`)['message'] as { result: { [k: string]: JsonValue } }).result

describe('the view host’s methods (browser.view, protocol 1.3)', () => {
  it('every method is the view capability’s, held: none is a tool, none is a tab tool', () => {
    expect(CAPABILITIES['browser.view'].methods).toEqual(VIEW_METHODS)
    for (const m of VIEW_METHODS) {
      expect(capabilityOfMethod(m)).toBe('browser.view')
      expect(capabilityOfTool(m)).toBeNull()
      expect((TAB_TOOL_NAMES as readonly string[]).includes(m)).toBe(false)
      expect(isViewMethod(m)).toBe(true)
    }
    expect(isViewMethod('click')).toBe(false)
  })

  it.each([...VIEW_METHODS])(
    '%s has a call fixture and an answer fixture, both strict',
    (m) => {
      const c = call(m)
      expect(c.name).toBe(m)
      expect(VIEW_INPUTS[m].safeParse(c.arguments).error).toBeUndefined()
      const r = result(`rpc-${nameOf(m)}-answer.json`)
      const text = (r['content'] as { text: string }[])[0]?.text ?? ''
      expect(VIEW_ANSWERS[m].safeParse(JSON.parse(text)).error).toBeUndefined()
      expect(readViewAnswer(m, r as never)).toMatchObject({ ok: true })
    },
  )

  it('a failure is read as its code; an unknown code is invalid', () => {
    const files = readdirSync(join(FIXTURES, 'up', 'grover-desktop')).filter(
      (f) => f.startsWith('rpc-view-') && !f.endsWith('-answer.json'),
    )
    expect(files.length).toBeGreaterThanOrEqual(5)
    expect(readViewAnswer('view_act_plan', result('rpc-view-act-plan-stale-ref.json'))).toEqual({
      ok: false,
      code: 'stale_ref',
    })
    expect(
      readViewAnswer('view_navigate', result('rpc-view-navigate-refused-address.json')),
    ).toEqual({ ok: false, code: 'refused_address' })
    expect(readViewAnswer('view_pages', result('rpc-view-pages-no-pane.json'))).toEqual({
      ok: false,
      code: 'no_pane',
    })
    expect(
      readViewAnswer('view_pages', viewResult({ code: 'moon' } as never, true) as never),
    ).toEqual({ ok: false, code: 'invalid' })
  })

  it('an answer from a newer desktop has its unknown fields stripped, never refused', () => {
    const r = readViewAnswer(
      'view_page_open',
      viewResult({
        id: 'tab-9',
        title: 'A',
        url: 'https://a.example/',
        extra: 1,
      } as never) as never,
    )
    expect(r).toEqual({ ok: true, value: { id: 'tab-9', title: 'A', url: 'https://a.example/' } })
    const snap = readViewAnswer(
      'view_snapshot',
      viewResult({
        title: 't',
        url: 'https://a.example/',
        hash: 'h',
        lines: [{ ref: 'e1', role: 'button', name: 'Go', glow: true }],
      } as never) as never,
    )
    expect(snap).toEqual({
      ok: true,
      value: {
        title: 't',
        url: 'https://a.example/',
        hash: 'h',
        lines: [{ ref: 'e1', role: 'button', name: 'Go' }],
      },
    })
  })

  it('a result that is not one is unreadable, never a throw', () => {
    expect(readViewAnswer('view_pages', null)).toEqual({ ok: false, code: 'unreadable' })
    expect(readViewAnswer('view_pages', { content: [{ type: 'text', text: '{' }] })).toEqual({
      ok: false,
      code: 'unreadable',
    })
    expect(
      readViewAnswer('view_pages', { content: [{ type: 'text', text: '{"pages":3}' }] }),
    ).toEqual({ ok: false, code: 'unreadable' })
  })

  it('a call with an unknown field, or a ninth act, is refused by the strict input', () => {
    expect(VIEW_INPUTS.view_pages.safeParse({ session: 'abcdefgh12', extra: 1 }).success).toBe(
      false,
    )
    const acts = Array.from({ length: 9 }, () => ({ kind: 'press', key: 'Tab' }))
    expect(
      VIEW_INPUTS.view_act_plan.safeParse({
        session: 'abcdefgh12',
        page: 'p',
        snapshot: 'h',
        acts,
      }).success,
    ).toBe(false)
    expect(VIEW_INPUTS.view_navigate.safeParse({ session: 'abcdefgh12', page: 'p' }).success).toBe(
      false,
    )
  })
})
