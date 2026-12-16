import { canvasAck, canvasSendSchema, hostAccepts } from './canvas-protocol'

// the desktop's copy of the click protocol
// works as the protocol. A spec outside this package holds the copy equal to the one the web app
// and the API share (the desktop reads no other package).
describe('the copy works as the protocol', () => {
  it('a v1 send parses; a v2 or a bare words message does not', () => {
    const m = { grover: 'canvas', v: 1, kind: 'send', id: 'k1', words: 'hi' }
    expect(canvasSendSchema.safeParse(m).success).toBe(true)
    expect(canvasSendSchema.safeParse({ ...m, v: 2 }).success).toBe(false)
    expect(canvasSendSchema.safeParse({ words: 'hi' }).success).toBe(false)
  })

  it('the checks answer ok false on a refusal and nothing on a stranger', () => {
    const base = {
      raw: { grover: 'canvas', v: 1, kind: 'send', id: 'k1', words: 'hi' },
      fromCanvas: true,
      active: true,
      frameThread: 'th_1',
      openThread: 'th_1',
      allow: () => true,
    }
    expect(hostAccepts(base)).toMatchObject({ post: true, words: 'hi' })
    expect(hostAccepts({ ...base, active: false })).toMatchObject({ ack: canvasAck('k1', false) })
    expect(hostAccepts({ ...base, fromCanvas: false })).toMatchObject({ ack: null })
  })
})
