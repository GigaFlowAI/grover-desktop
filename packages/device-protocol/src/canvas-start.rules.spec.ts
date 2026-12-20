import { CANVAS_PACKAGE_MAX_BYTES, canvasStartOf } from './canvas-folder'

// a canvas's start script, by the box canvas server's own
// rule, shared so the box and the API's Mac rule decide alike. The API's
// `canvas-start-parity.spec.ts` runs the box's `startScriptOf` on the same files.

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text)

describe('canvasStartOf, the box’s start rule', () => {
  it('a non-blank string scripts.start is the start, as written', () => {
    expect(canvasStartOf(bytes('{"scripts":{"start":"node server.js"}}'))).toBe('node server.js')
    expect(canvasStartOf(bytes('{"scripts":{"start":"  vite --port $PORT "}}'))).toBe(
      '  vite --port $PORT ',
    )
  })

  it.each([
    ['no package.json, or not a plain file', null],
    ['no scripts', bytes('{"name":"crew-board"}')],
    ['no start', bytes('{"scripts":{"build":"tsc"}}')],
    ['a blank start', bytes('{"scripts":{"start":"  "}}')],
    ['a start that is not a string', bytes('{"scripts":{"start":["node","a.js"]}}')],
    ['scripts that are not an object', bytes('{"scripts":"node a.js"}')],
    ['JSON that is not an object', bytes('["node a.js"]')],
    ['JSON null', bytes('null')],
    ['not valid JSON', bytes('{not json')],
    ['a byte-order mark first', bytes('\uFEFF{"scripts":{"start":"node a.js"}}')],
  ])('%s: no start', (_, pkg) => {
    expect(canvasStartOf(pkg)).toBeNull()
  })

  it('a file past 1 MiB is passed over; at 1 MiB it is read', () => {
    const head = '{"scripts":{"start":"node a.js"},"pad":"'
    const at = (n: number) => bytes(`${head}${'x'.repeat(n - head.length - 2)}"}`)
    expect(at(CANVAS_PACKAGE_MAX_BYTES).byteLength).toBe(CANVAS_PACKAGE_MAX_BYTES)
    expect(canvasStartOf(at(CANVAS_PACKAGE_MAX_BYTES))).toBe('node a.js')
    expect(canvasStartOf(at(CANVAS_PACKAGE_MAX_BYTES + 1))).toBeNull()
  })
})
