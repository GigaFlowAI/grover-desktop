import {
  DEV_ORIGIN,
  FLAVOURS,
  PLATFORM_ORIGIN,
  buildOrigin,
  flavourNamed,
  originAllowed,
  type Flavour,
} from './flavour.cjs'

// the two flavours' values and the release lock.
const { dev, release } = FLAVOURS

describe('the dev flavour', () => {
  it('Grover (Dev), its own ids and scheme, fixed to local dev, signed with "Grover Dev"', () => {
    expect(dev).toEqual({
      name: 'dev',
      productName: 'Grover (Dev)',
      bundleId: 'ai.trygrover.desktop.dev',
      messagesBundleId: 'ai.trygrover.desktop.dev.messages',
      scheme: 'grover-dev',
      origin: 'http://app.localhost:3000',
      supportFolder: 'Grover (Dev)',
      keychainServices: ['Grover (Dev) Safe Storage', 'ai.trygrover.desktop.dev.messages'],
      signingIdentity: 'Grover Dev',
      icon: 'icon-dev.icns',
    })
    expect(DEV_ORIGIN).toBe(dev.origin)
  })

  it('the release flavour is the Grover platform app, signed only by the release runner', () => {
    expect(release.productName).toBe('Grover')
    expect(release.bundleId).toBe('ai.trygrover.desktop')
    expect(release.messagesBundleId).toBe('ai.trygrover.desktop.messages')
    expect(release.scheme).toBe('grover')
    expect(release.origin).toBe(PLATFORM_ORIGIN)
    expect(PLATFORM_ORIGIN).toBe('https://app.trygrover.ai')
    expect(release.signingIdentity).toBeNull()
    expect(release.icon).toBe('icon.icns')
  })

  it('an unknown flavour is a build bug', () => {
    expect(flavourNamed('dev')).toBe(dev)
    expect(() => flavourNamed('staging')).toThrow(/unknown flavour/)
    expect(() => flavourNamed('toString')).toThrow(/unknown flavour/)
  })

  it('the flavours are frozen, so nothing changes one at run time', () => {
    expect(Object.isFrozen(FLAVOURS)).toBe(true)
    expect(Object.isFrozen(dev)).toBe(true)
    expect(Object.isFrozen(dev.keychainServices)).toBe(true)
  })
})

describe('dev and release side by side', () => {
  const values = (f: Flavour): string[] => [
    f.productName,
    f.bundleId,
    f.messagesBundleId,
    f.scheme,
    f.supportFolder,
    ...f.keychainServices,
  ]

  it('no id, scheme, support folder or Keychain item is shared', () => {
    const shared = values(dev).filter((v) => values(release).includes(v))
    expect(shared).toEqual([])
  })

  it('each Messages part id sits under its own app id', () => {
    for (const f of [dev, release]) expect(f.messagesBundleId).toBe(`${f.bundleId}.messages`)
  })

  it('the Keychain items follow the app name Electron reads and the part id', () => {
    for (const f of [dev, release])
      expect(f.keychainServices).toEqual([`${f.productName} Safe Storage`, f.messagesBundleId])
  })
})

describe('the release lock', () => {
  it('a release build accepts only the Grover platform', () => {
    expect(originAllowed(release, 'https://app.trygrover.ai')).toBe(true)
    expect(originAllowed(release, 'https://app.trygrover.ai/chat')).toBe(true)
    for (const o of [
      'http://app.localhost:3000',
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'http://app.trygrover.ai',
      'https://www.trygrover.ai',
      'https://app.trygrover.ai.evil.example',
      'nonsense',
    ])
      expect(originAllowed(release, o)).toBe(false)
  })

  it('a dev build accepts only a host on this computer over plain http', () => {
    for (const o of [
      'http://app.localhost:3000',
      'http://localhost:3000',
      'http://LOCALHOST:4000',
      'http://127.0.0.1:3000',
      'http://platform.localhost',
    ])
      expect(originAllowed(dev, o)).toBe(true)
    for (const o of [
      'https://app.trygrover.ai',
      'https://app.localhost:3000',
      'http://localhost.example.com',
      'http://127.0.0.2:3000',
      'http://192.168.1.4:3000',
      'file:///etc/hosts',
      '',
    ])
      expect(originAllowed(dev, o)).toBe(false)
  })

  it('a build is fixed to its flavour origin, or to an allowed one asked for', () => {
    expect(buildOrigin(dev)).toBe('http://app.localhost:3000')
    expect(buildOrigin(dev, 'http://localhost:3000/x')).toBe('http://localhost:3000')
    expect(buildOrigin(release)).toBe('https://app.trygrover.ai')
    expect(() => buildOrigin(dev, 'https://app.trygrover.ai')).toThrow(/dev build can't use/)
    expect(() => buildOrigin(release, 'http://app.localhost:3000')).toThrow(
      /release build can't use/,
    )
  })

  it('neither flavour ever accepts the other one origin', () => {
    expect(originAllowed(release, dev.origin)).toBe(false)
    expect(originAllowed(dev, release.origin)).toBe(false)
  })
})
