import { FakePtySource } from '../testing'

// the fake PTY source the host core's specs inject: it echoes what is written, records each
// spawn and each size, and ends with its exit.

const enc = new TextEncoder()
const dec = new TextDecoder()

describe('the fake PTY source', () => {
  it('echoes input, takes a resize, and exits when killed', async () => {
    const source = new FakePtySource()
    const pty = await source.spawn({
      argv: ['agent'],
      env: { TERM: 'xterm-256color' },
      cwd: '/w',
      size: { cols: 80, rows: 24 },
    })
    let out = ''
    pty.onData((b) => (out += dec.decode(b)))
    pty.write(enc.encode('hello'))
    expect(out).toBe('hello')
    pty.resize({ cols: 100, rows: 30 })
    expect(source.sizes()).toEqual([
      { cols: 80, rows: 24 },
      { cols: 100, rows: 30 },
    ])
    expect(source.spawned.map((s) => s.argv)).toEqual([['agent']])
    await pty.kill()
    expect(await pty.exited).toEqual({ how: 'exit', code: 0 })
  })
})
