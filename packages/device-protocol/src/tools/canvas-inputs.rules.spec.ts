import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CAPABILITIES, capabilityOfMethod, capabilityOfTool } from '../capabilities'
import type { JsonValue } from '../json'
import {
  CANVAS_INPUTS_ANSWERS,
  CANVAS_INPUTS_INPUTS,
  CANVAS_INPUTS_LIMITS,
  CANVAS_INPUTS_METHODS,
  canvasInputsResult,
  isCanvasInputsMethod,
  readCanvasInputsAnswer,
} from './canvas-inputs'

// `canvas.inputs`. The 1.6
// fixtures are the call the API sends and the answers the desktop gives; both sides read them.

const FIXTURES = join(__dirname, '..', '..', 'fixtures', '1.6')
const read = (p: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as Record<string, unknown>
const call = () =>
  (
    read('down/rpc-canvas-inputs.json')['message'] as {
      params: { name: string; arguments: Record<string, unknown> }
    }
  ).params
const result = (file: string) =>
  (read(`up/grover-desktop/${file}`)['message'] as { result: JsonValue }).result

const SESSION = 'as_3f2b1c0d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const ASK = '20261220-101500-a3f9'
const LINK = { link: '/api/v1/dev/files/abc.def', bytes: 10 }

describe('canvas.inputs, a held method of the desktop', () => {
  it('its one method is canvas.inputs’s, held: never a tool, so no allow-list or model can name it', () => {
    expect(CAPABILITIES['canvas.inputs']).toMatchObject({
      version: 1,
      platforms: ['macos', 'windows', 'linux'],
      permissions: [],
      tools: [],
      frames: [],
      vendor: 'grover-desktop',
    })
    expect(CAPABILITIES['canvas.inputs'].methods).toEqual(CANVAS_INPUTS_METHODS)
    expect(CANVAS_INPUTS_METHODS).toEqual(['canvas_inputs'])
    expect(capabilityOfMethod('canvas_inputs')).toBe('canvas.inputs')
    expect(capabilityOfTool('canvas_inputs')).toBeNull()
    expect(isCanvasInputsMethod('canvas_inputs')).toBe(true)
    expect(isCanvasInputsMethod('folder_read')).toBe(false)
  })

  it('the call fixture and the answer fixtures are strict and read back by the server', () => {
    const c = call()
    expect(c.name).toBe('canvas_inputs')
    expect(CANVAS_INPUTS_INPUTS.canvas_inputs.safeParse(c.arguments).error).toBeUndefined()
    const r = result('rpc-canvas-inputs-answer.json') as { content: { text: string }[] }
    expect(
      CANVAS_INPUTS_ANSWERS.canvas_inputs.safeParse(JSON.parse(r.content[0]?.text ?? '')).error,
    ).toBeUndefined()
    expect(readCanvasInputsAnswer(r as never)).toMatchObject({
      ok: true,
      value: { placed: [{ ask: ASK, name: 'IMG_2041.jpg' }] },
    })
    expect(readCanvasInputsAnswer(result('rpc-canvas-inputs-no-folder.json'))).toEqual({
      ok: false,
      code: 'no_folder',
    })
  })

  it.each([
    ['a name with a folder', { ask: ASK, name: '../x.png', file: LINK }],
    ['a name with a slash', { ask: ASK, name: 'a/b.png', file: LINK }],
    ['a dot name', { ask: ASK, name: '.env', file: LINK }],
    ['an ask that is a path', { ask: '../..', name: 'a.png', file: LINK }],
    [
      'a file past a chat file’s bytes',
      { ask: ASK, name: 'a.png', file: { ...LINK, bytes: 105e6 } },
    ],
    ['another conversion', { ask: ASK, name: 'a.png', file: LINK, convert: 'png' }],
    ['an unknown field', { ask: ASK, name: 'a.png', file: LINK, path: '/etc' }],
  ])('a call that places %s does not parse', (_why, file) => {
    const args = { session: SESSION, place: [file], remove: [] }
    expect(CANVAS_INPUTS_INPUTS.canvas_inputs.safeParse(args).success).toBe(false)
  })

  it('a call is bounded: 50 placed, 500 taken out; the device answers in 25 s', () => {
    const one = { ask: ASK, name: 'a.png', file: LINK }
    const parse = (place: number, remove: number) =>
      CANVAS_INPUTS_INPUTS.canvas_inputs.safeParse({
        session: SESSION,
        place: Array.from({ length: place }, () => one),
        remove: Array.from({ length: remove }, () => ({ ask: ASK, name: 'a.png' })),
      }).success
    expect(parse(50, 500)).toBe(true)
    expect(parse(51, 0)).toBe(false)
    expect(parse(0, 501)).toBe(false)
    expect(CANVAS_INPUTS_LIMITS.deadlineMs).toBeLessThan(30_000)
  })

  it('an answer the server can’t trust reads unreadable; an unknown failure code reads failed', () => {
    const bad = canvasInputsResult({
      placed: [{ ask: ASK, name: '../../x' }],
      failed: [],
      removed: [],
    })
    expect(readCanvasInputsAnswer(bad)).toEqual({ ok: false, code: 'unreadable' })
    expect(readCanvasInputsAnswer('nope')).toEqual({ ok: false, code: 'unreadable' })
    const odd = canvasInputsResult({ code: 'gone_fishing' } as never, true)
    expect(readCanvasInputsAnswer(odd)).toEqual({ ok: false, code: 'failed' })
  })
})
