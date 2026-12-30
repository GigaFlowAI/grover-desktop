import {
  externalAllowed,
  locksNavigation,
  navigationVerdict,
  openVerdict,
  resolveOrigin,
  GROVER_ORIGIN,
} from './origins.rules'

const t = { origin: 'https://app.example.test' }

describe('navigation lock', () => {
  it('only the Grover origin is allowed', () => {
    expect(navigationVerdict('https://app.example.test/chats/1?x=1', t)).toBe('allow')
    expect(navigationVerdict('https://evil.example/', t)).toBe('external')
    expect(navigationVerdict('https://app.example.test.evil.example/', t)).toBe('external')
    expect(navigationVerdict('http://app.example.test/', t)).toBe('block') // scheme is part of the origin
    expect(navigationVerdict('https://app.example.test@evil.example/', t)).toBe('external')
  })

  it('a vendor’s sign-in goes to the system browser from its first page', () => {
    for (const u of [
      'https://accounts.google.com/o/oauth2/v2/auth?state=s',
      'https://accounts.youtube.com/accounts/SetSID',
      'https://appcenter.intuit.com/connect/oauth2',
      'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      'https://github.com/login/oauth/authorize',
    ])
      expect(navigationVerdict(u, t)).toBe('external')
  })

  it('the lock is on the view’s own page; a frame’s redirect (a repo’s live preview) stays in its frame', () => {
    expect(locksNavigation({ isMainFrame: true })).toBe(true)
    expect(locksNavigation({ isMainFrame: false })).toBe(false)
  })

  it('an https or mailto URL outside goes to the system browser, the rest is cancelled', () => {
    expect(navigationVerdict('mailto:a@b.test', t)).toBe('external')
    for (const u of [
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,x',
      'ftp://x/',
      'not a url',
    ])
      expect(navigationVerdict(u, t)).toBe('block')
  })
})

describe('external schemes limited', () => {
  it('only https: and mailto: reach the system', () => {
    expect(externalAllowed('https://x.test')).toBe(true)
    expect(externalAllowed('mailto:a@b.test')).toBe(true)
    for (const u of ['http://x.test', 'file:///x', 'smb://x', 'ms-msdt:/x', 'vscode://x', '/x'])
      expect(externalAllowed(u)).toBe(false)
  })
})

describe('window.open', () => {
  it('an https or mailto URL opens in the system browser, a sign-in too; the rest is dropped', () => {
    expect(openVerdict('https://accounts.google.com/x')).toBe('external')
    expect(openVerdict('https://app.example.test/x')).toBe('external')
    expect(openVerdict('mailto:a@b.test')).toBe('external')
    expect(openVerdict('file:///x')).toBe('block')
  })
})

describe('the origin', () => {
  it('GROVER_DESKTOP_ORIGIN is honoured only when not packaged', () => {
    const env = { GROVER_DESKTOP_ORIGIN: 'http://127.0.0.1:5555/ignored/path' }
    expect(resolveOrigin(false, env)).toBe('http://127.0.0.1:5555')
    expect(resolveOrigin(true, env)).toBe(GROVER_ORIGIN)
    expect(resolveOrigin(false, {})).toBe(GROVER_ORIGIN)
    expect(resolveOrigin(false, { GROVER_DESKTOP_ORIGIN: 'file:///x' })).toBe(GROVER_ORIGIN)
    expect(resolveOrigin(false, { GROVER_DESKTOP_ORIGIN: 'nonsense' })).toBe(GROVER_ORIGIN)
  })
})
