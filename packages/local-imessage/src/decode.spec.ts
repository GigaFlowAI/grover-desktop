import { UNREADABLE_MESSAGE } from '@grover/device-protocol'
import { typedstream } from './__fixtures__/chat-db-fixtures'
import { decodeAttributedBody, messageText } from './decode'

describe('attributedBody decoding', () => {
  it('the text column wins', () => {
    expect(
      messageText({ text: 'hi', attributedBody: typedstream('other'), hasAttachments: false }),
    ).toBe('hi')
  })

  it('with no text column, the typedstream string is the text', () => {
    expect(decodeAttributedBody(typedstream('See you at 6?'))).toBe('See you at 6?')
    expect(
      messageText({
        text: null,
        attributedBody: typedstream('See you at 6?'),
        hasAttachments: false,
      }),
    ).toBe('See you at 6?')
  })

  it('a mutable string, emoji and a long (two-byte length) text decode', () => {
    expect(decodeAttributedBody(typedstream('ok', { mutable: true }))).toBe('ok')
    expect(decodeAttributedBody(typedstream('Café 👋 日本語'))).toBe('Café 👋 日本語')
    const long = 'x'.repeat(300)
    expect(decodeAttributedBody(typedstream(long))).toBe(long)
    const longer = 'y'.repeat(70_000)
    expect(decodeAttributedBody(typedstream(longer))).toBe(longer)
  })

  it('an attachment marker is dropped from the text', () => {
    expect(messageText({ text: '￼', attributedBody: null, hasAttachments: true })).toBe('')
    expect(
      messageText({ text: null, attributedBody: typedstream('￼ look'), hasAttachments: true }),
    ).toBe('look')
  })

  it('anything undecodable reads as the placeholder, never an error', () => {
    const cases: (Uint8Array | null)[] = [
      Buffer.from('not a typedstream at all, just some bytes here'),
      Buffer.from([0x04, 0x0b, ...Buffer.from('streamtyped'), 0x01, 0x2b]),
      // The class name is there but the length runs past the end of the blob.
      Buffer.concat([
        Buffer.from('xxxxxxxxxxxxxxxxNSString'),
        Buffer.from([0x01, 0x2b, 0x7f, 0x41]),
      ]),
      // A length of zero.
      Buffer.concat([Buffer.from('xxxxxxxxxxxxxxxxNSString'), Buffer.from([0x01, 0x2b, 0x00])]),
      // Invalid UTF-8 in the string.
      Buffer.concat([
        Buffer.from('xxxxxxxxxxxxxxxxNSString'),
        Buffer.from([0x01, 0x2b, 0x02, 0xff, 0xfe]),
      ]),
      new Uint8Array(0),
    ]
    for (const body of cases) {
      expect(decodeAttributedBody(body)).toBeNull()
      const nothing = messageText({ text: null, attributedBody: body, hasAttachments: false })
      expect(nothing === UNREADABLE_MESSAGE || (body?.length === 0 && nothing === '')).toBe(true)
    }
    expect(
      messageText({
        text: null,
        attributedBody: Buffer.from('garbagegarbagegarbage'),
        hasAttachments: false,
      }),
    ).toBe(UNREADABLE_MESSAGE)
    // An attachment alone with an unreadable body is an empty message, not an unreadable one.
    expect(
      messageText({
        text: null,
        attributedBody: Buffer.from('garbagegarbagegarbage'),
        hasAttachments: true,
      }),
    ).toBe('')
  })

  it('a row with no text and no body (a system row) reads empty', () => {
    expect(messageText({ text: null, attributedBody: null, hasAttachments: false })).toBe('')
  })
})
