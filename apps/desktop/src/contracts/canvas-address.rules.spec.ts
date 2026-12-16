import { canvasAddress, canvasRequestAllowed } from './canvas-address'
import { CANVAS_WORDS_MAX, canvasWords } from './canvas-protocol'
import { refusedAddress } from './view-address'

// the canvas tab's own allow rule.
const O = 'https://app.trygrover.ai'
const T = 'th_crew1'
const good = `${O}/api/v1/canvas/${T}/v/5?k=abc.DEF_123-x`

describe('canvasAddress is exactly this chat’s keyed canvas URL', () => {
  it('the keyed serve address of this chat, any version, is the canvas', () => {
    expect(canvasAddress(good, O, T)).toBe(true)
    expect(canvasAddress(`${O}/api/v1/canvas/${T}/v/1?k=k`, O, T)).toBe(true)
    // The dev build's local origin is a canvas host too (view-address refuses it).
    const dev = 'http://app.localhost:3000'
    expect(canvasAddress(`${dev}/api/v1/canvas/${T}/v/2?k=k`, dev, T)).toBe(true)
    expect(refusedAddress(`${dev}/api/v1/canvas/${T}/v/2?k=k`, [])).toBe('refused_address')
  })

  it.each([
    ['another chat', `${O}/api/v1/canvas/th_other/v/5?k=k`],
    ['another origin', `https://evil.test/api/v1/canvas/${T}/v/5?k=k`],
    ['a look-alike origin', `https://app.trygrover.ai.evil.test/api/v1/canvas/${T}/v/5?k=k`],
    ['plain http to an https origin', `http://app.trygrover.ai/api/v1/canvas/${T}/v/5?k=k`],
    ['no key', `${O}/api/v1/canvas/${T}/v/5`],
    ['an empty key', `${O}/api/v1/canvas/${T}/v/5?k=`],
    ['two keys', `${O}/api/v1/canvas/${T}/v/5?k=a&k=b`],
    ['another parameter', `${O}/api/v1/canvas/${T}/v/5?k=a&x=1`],
    ['a fragment', `${O}/api/v1/canvas/${T}/v/5?k=a#top`],
    ['credentials', `https://u:p@app.trygrover.ai/api/v1/canvas/${T}/v/5?k=a`],
    ['version 0', `${O}/api/v1/canvas/${T}/v/0?k=a`],
    ['no version', `${O}/api/v1/canvas/${T}/v/?k=a`],
    ['another route', `${O}/api/v1/threads/${T}/canvas?k=a`],
    ['a path below it', `${O}/api/v1/canvas/${T}/v/5/x?k=a`],
    ['a dot segment', `${O}/api/v1/canvas/${T}/../th_other/v/5?k=a`],
    ['the app itself', `${O}/`],
    ['a data URL', 'data:text/html,<p>hi</p>'],
    ['javascript', 'javascript:alert(1)'],
    ['not a URL', 'nope'],
  ])('%s is not the canvas', (_n, url) => {
    expect(canvasAddress(url, O, T)).toBe(false)
  })

  it('a malformed chat id or origin is never a canvas', () => {
    expect(canvasAddress(good, O, '')).toBe(false)
    expect(canvasAddress(good, O, 'th/crew1')).toBe(false)
    expect(canvasAddress(good, 'not an origin', T)).toBe(false)
  })
})

describe('the partition lets through only the canvas and data:', () => {
  it('the canvas address and the page’s own data: pass', () => {
    expect(canvasRequestAllowed(good, O, T)).toBe(true)
    expect(canvasRequestAllowed('data:image/png;base64,iVBOR', O, T)).toBe(true)
  })

  it.each([
    ['an outside fetch', 'https://evil.test/steal?c=1'],
    ['an outside image', 'https://images.example.test/a.png'],
    ['Grover’s own API', `${O}/api/v1/threads`],
    ['Grover’s session', `${O}/api/v1/auth/me`],
    ['another chat’s canvas', `${O}/api/v1/canvas/th_other/v/1?k=k`],
    ['a blob', 'blob:https://app.trygrover.ai/1234'],
    ['a socket', 'wss://evil.test/'],
    ['a file', 'file:///etc/passwd'],
    ['the favicon', `${O}/favicon.ico`],
  ])('%s is refused', (_n, url) => {
    expect(canvasRequestAllowed(url, O, T)).toBe(false)
  })
})

describe('the words a click posts', () => {
  it('trimmed, 1–280 characters', () => {
    expect(canvasWords('  picked Fri AM \n')).toBe('picked Fri AM')
    expect(canvasWords('x'.repeat(CANVAS_WORDS_MAX))).toBe('x'.repeat(280))
  })

  it('empty, blank, overlong or not text is refused', () => {
    expect(canvasWords('')).toBeNull()
    expect(canvasWords('   ')).toBeNull()
    expect(canvasWords('x'.repeat(281))).toBeNull()
    expect(canvasWords(42)).toBeNull()
    expect(canvasWords({ words: 'hi' })).toBeNull()
    expect(canvasWords(undefined)).toBeNull()
  })
})
