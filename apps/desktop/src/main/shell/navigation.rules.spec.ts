import {
  externalAllowed,
  locksNavigation,
  navigationVerdict,
  popupVerdict,
  resolveOauthOrigins,
  resolveOrigin,
  windowOpenVerdict,
  GROVER_ORIGIN,
  OAUTH_ORIGINS,
} from './origins.rules'

const t = { origin: 'https://app.example.test', oauth: ['https://accounts.google.com'] }

describe('navigation lock', () => {
  it('a Grover or OAuth origin is allowed; any other is not', () => {
    expect(navigationVerdict('https://app.example.test/chats/1?x=1', t)).toBe('allow')
    expect(navigationVerdict('https://accounts.google.com/o/oauth2/auth', t)).toBe('allow')
    expect(navigationVerdict('https://evil.example/', t)).toBe('external')
    expect(navigationVerdict('https://app.example.test.evil.example/', t)).toBe('external')
    expect(navigationVerdict('http://app.example.test/', t)).toBe('block') // scheme is part of the origin
    expect(navigationVerdict('https://app.example.test@evil.example/', t)).toBe('external')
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

describe('OAuth child window and hand-back', () => {
  it('window.open of an OAuth origin opens the child; others go out or are dropped', () => {
    expect(windowOpenVerdict('https://accounts.google.com/x', t)).toBe('oauth')
    expect(windowOpenVerdict('https://app.example.test/x', t)).toBe('external')
    expect(windowOpenVerdict('https://other.test/x', t)).toBe('external')
    expect(windowOpenVerdict('file:///x', t)).toBe('block')
  })

  it('the child may stay on OAuth origins; landing on Grover hands back; else blocked', () => {
    expect(popupVerdict('https://accounts.google.com/signin', t)).toBe('allow')
    expect(popupVerdict('https://app.example.test/api/auth/callback?code=1', t)).toBe('hand-back')
    expect(popupVerdict('https://evil.test/', t)).toBe('block')
    expect(popupVerdict('file:///x', t)).toBe('block')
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

  it('extra OAuth origins count only when not packaged', () => {
    const env = { GROVER_DESKTOP_OAUTH_ORIGINS: 'http://127.0.0.1:6000, nope' }
    expect(resolveOauthOrigins(true, env)).toEqual(OAUTH_ORIGINS)
    expect(resolveOauthOrigins(false, env)).toEqual([...OAUTH_ORIGINS, 'http://127.0.0.1:6000'])
  })
})
