import { browserAddress } from './browser-address'

// what counts as a web address. The same cases
// run in the web app's copy (`group-canvas/browser-address.rules.spec.ts`).

describe('http(s) only, a bare host gets https://', () => {
  it.each([
    ['https://docs.example.com/page?x=1#top', 'https://docs.example.com/page?x=1#top'],
    ['http://example.com', 'http://example.com/'],
    ['HTTPS://Example.com/A', 'https://example.com/A'],
    ['docs.example.com', 'https://docs.example.com/'],
    ['  docs.example.com/schedule?week=3  ', 'https://docs.example.com/schedule?week=3'],
    ['example.com:8080/x', 'https://example.com:8080/x'],
    ['localhost:3000', 'https://localhost:3000/'],
  ])('%s opens as %s', (typed, loaded) => {
    expect(browserAddress(typed)).toBe(loaded)
  })

  it.each([
    '',
    '   ',
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<p>hi</p>',
    'file:///etc/passwd',
    'about:blank',
    'chrome://settings',
    'view-source:https://example.com',
    'grover://pair?token=x',
    'mailto:dana@example.com',
    'ftp://example.com/file',
    'ws://example.com/socket',
    'hello',
    'hello world',
    'what is the weather in the city',
    'https://user:secret@example.com/',
    'https://',
    'foo:bar',
  ])('%j is not a web address', (typed) => {
    expect(browserAddress(typed)).toBeNull()
  })

  it('an address past 2000 characters is refused', () => {
    expect(browserAddress(`https://example.com/${'a'.repeat(2000)}`)).toBeNull()
  })
})
