import { deepLinkArg, parseDeepLink } from './deeplink.rules'

describe('grover:// links', () => {
  const V = 'v'.repeat(43)
  it('open?path=/… and the pair link parse', () => {
    expect(parseDeepLink('grover://open?path=/chats/1')).toEqual({
      kind: 'open',
      path: '/chats/1',
    })
    expect(parseDeepLink('grover://open?path=%2Fcanvas%3Ftab%3D1')).toEqual({
      kind: 'open',
      path: '/canvas?tab=1',
    })
    const pair = `grover://pair?code=AB12-cd_34&host=app.trygrover.ai&verifier=${V}`
    expect(parseDeepLink(pair)).toEqual({ kind: 'pair', link: pair })
    const local = `grover://pair?host=localhost:3000&verifier=${V}&code=ABCDEFGH`
    expect(parseDeepLink(local)).toEqual({ kind: 'pair', link: local })
    const signedIn = `grover://pair?code=ABCDEFGH&host=app.trygrover.ai&verifier=${V}&state=${'s'.repeat(32)}`
    expect(parseDeepLink(signedIn)).toEqual({ kind: 'pair', link: signedIn })
  })

  it('a path that leaves the Grover origin is ignored', () => {
    for (const path of [
      '//evil.test/x',
      'https://evil.test/',
      '/\\evil.test',
      '\\\\evil.test',
      'evil',
      '',
      '/a\nb',
      '/' + 'a'.repeat(2001),
    ])
      expect(parseDeepLink(`grover://open?path=${encodeURIComponent(path)}`)).toBeNull()
  })

  it('any other host, scheme, extra parameter or acting link is ignored', () => {
    for (const raw of [
      'grover://canvas?id=1',
      'grover://watch?id=1',
      'grover://tabs?act=click',
      'grover://open',
      'grover://open?path=/x&extra=1',
      'grover://open?path=/x#frag',
      'grover://open/deep?path=/x',
      'grover://user@open?path=/x',
      'grover://pair?code=abc',
      'grover://pair?code=ABCDEFGH',
      `grover://pair?code=has space&host=app.trygrover.ai&verifier=${V}`,
      `grover://pair?code=ABCDEFGH&host=evil/x&verifier=${V}`,
      `grover://pair?code=ABCDEFGH&host=app.trygrover.ai&verifier=short`,
      `grover://pair?code=ABCDEFGH&host=app.trygrover.ai&verifier=${V}&extra=1`,
      `grover://pair?code=ABCDEFGH&host=app.trygrover.ai&verifier=${V}&state=x`,
      `grover://pair?code=ABCDEFGH&code=ABCDEFGH&verifier=${V}`,
      'grover://pair',
      'https://app.trygrover.ai/',
      'javascript:alert(1)',
      'grover:open?path=/x',
      'nonsense',
    ])
      expect(parseDeepLink(raw)).toBeNull()
  })

  it('a second launch carries its link in the command line', () => {
    expect(deepLinkArg(['electron', '--flag', 'grover://open?path=/x'])).toBe(
      'grover://open?path=/x',
    )
    expect(deepLinkArg(['electron'])).toBeNull()
  })
})
