import { classifyInput, typedNudge } from './core-parts'

// the host core's pure input rules: how a nudge is typed (nothing in its text can end the
// paste, move the cursor or press Enter), and which owner bytes are keystrokes or Enter.

const enc = new TextEncoder()
const kind = (text: string, inPaste = false) => classifyInput(enc.encode(text), inPaste)

describe('a nudge’s text is typed inert', () => {
  it('escapes and C0/C1 controls are stripped and newlines fold to spaces, inside the paste', () => {
    const text = 'a\x1b[201~b\x1b[Zc\rd\ne\u0085f\u0007g'
    expect(typedNudge('bracketed-paste', text)).toBe('\x1b[200~a[201~b[Zc d efg\x1b[201~\r')
    expect(typedNudge('plain', text)).toBe('a[201~b[Zc d efg\r')
  })
})

describe('what the owner’s bytes are', () => {
  it('terminal replies (cursor position, device attributes, focus, mouse) are not keystrokes', () => {
    for (const reply of [
      '\x1b[12;40R',
      '\x1b[?1;2c',
      '\x1b[>0;276;0c',
      '\x1b[I',
      '\x1b[O',
      '\x1b[<0;10;5M',
      '\x1b[<0;10;5m',
      '\x1b[M !!',
    ])
      expect({ reply, ...kind(reply) }).toEqual({
        reply,
        keystroke: false,
        enter: false,
        inPaste: false,
      })
  })

  it('a carriage return is Enter; a newline is not; neither is one inside a bracketed paste', () => {
    expect(kind('ls\r')).toEqual({ keystroke: true, enter: true, inPaste: false })
    expect(kind('a\nb')).toEqual({ keystroke: true, enter: false, inPaste: false })
    expect(kind('\x1b[200~x\ry\x1b[201~')).toEqual({
      keystroke: true,
      enter: false,
      inPaste: false,
    })
  })

  it('a paste that spans writes keeps its state', () => {
    expect(kind('\x1b[200~half\r')).toEqual({ keystroke: true, enter: false, inPaste: true })
    expect(kind('rest\r\x1b[201~', true)).toEqual({ keystroke: true, enter: false, inPaste: false })
    expect(kind('\r', false)).toEqual({ keystroke: true, enter: true, inPaste: false })
  })
})
