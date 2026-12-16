import { FLAVOURS } from '../../../build/flavour.cjs'
import { BUILD, asGroverLink, resolveBuild } from './build-flavour'
import { GROVER_ORIGIN, resolveOrigin } from './origins.rules'

// the origin a packaged build loads is the one its
// flavour was built with; only an unpackaged run (the e2e) may be pointed elsewhere.

describe('the origin a build loads', () => {
  it('a packaged dev build loads its build origin, whatever the environment says', () => {
    const env = { GROVER_DESKTOP_ORIGIN: 'https://evil.example' }
    expect(resolveOrigin(true, env, 'http://app.localhost:3000')).toBe('http://app.localhost:3000')
    expect(resolveOrigin(true, env)).toBe(GROVER_ORIGIN)
  })

  it('an unpackaged run may still be pointed at a fixture origin', () => {
    const env = { GROVER_DESKTOP_ORIGIN: 'http://127.0.0.1:5555' }
    expect(resolveOrigin(false, env, 'http://app.localhost:3000')).toBe('http://127.0.0.1:5555')
    expect(resolveOrigin(false, {}, 'http://app.localhost:3000')).toBe('http://app.localhost:3000')
  })

  it('a bundle without build constants is the release flavour, on the platform', () => {
    expect(BUILD.flavour).toBe(FLAVOURS.release)
    expect(BUILD.origin).toBe('https://app.trygrover.ai')
    expect(resolveBuild(undefined, undefined)).toEqual(BUILD)
  })

  it('a dev bundle loads local dev; one fixed to the platform never starts', () => {
    expect(resolveBuild('dev', 'http://app.localhost:3000')).toEqual({
      flavour: FLAVOURS.dev,
      origin: 'http://app.localhost:3000',
    })
    expect(() => resolveBuild('dev', 'https://app.trygrover.ai')).toThrow(/dev build can't use/)
  })

  it('a release bundle fixed to a local host never starts', () => {
    expect(() => resolveBuild('release', 'http://app.localhost:3000')).toThrow(
      /release build can't use/,
    )
  })
})

describe('a dev build answers its own scheme', () => {
  it('grover-dev:// is read as grover://; other links are left as they are', () => {
    expect(asGroverLink('grover-dev://open?path=/chat', 'grover-dev')).toBe(
      'grover://open?path=/chat',
    )
    expect(asGroverLink('grover://open?path=/chat', 'grover-dev')).toBe('grover://open?path=/chat')
    expect(asGroverLink('https://x.example', 'grover-dev')).toBe('https://x.example')
    expect(asGroverLink('grover://pair?code=A', 'grover')).toBe('grover://pair?code=A')
  })
})
