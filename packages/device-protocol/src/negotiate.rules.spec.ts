import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CAPABILITY_IDS, CAPABILITIES } from './capabilities'
import { helloFrameSchema, welcomeFor, welcomeFrameSchema } from './frames'
import { PROTOCOL, featuresOf, negotiate, parseProtocol } from './version'

const FIXTURES = join(__dirname, '..', 'fixtures')
const read = (p: string): object => JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as object
/** A welcome without its capabilities, which are always this build's catalog (checked below). */
const sansCapabilities = (w: object | null): object => {
  const rest = { ...((w ?? {}) as Record<string, unknown>) }
  delete rest['capabilities']
  return rest
}

describe('version negotiation', () => {
  it('this build speaks 1.6, and a version is MAJOR.MINOR', () => {
    expect(PROTOCOL).toBe('1.6')
    expect(parseProtocol('1.4')).toEqual({ major: 1, minor: 4 })
    for (const bad of ['1', '1.0.0', 'v1.0', '', '1.x', '12345.1'])
      expect(parseProtocol(bad)).toBeNull()
  })

  it('hello carries protocol and the manifest; welcome answers with protocol, features and capabilities', () => {
    const hello = helloFrameSchema.parse(read('1.0/up/grover-desktop/hello-macos.json'))
    expect(hello.protocol).toBe('1.0')
    expect(Object.keys(hello.manifest.capabilities)).toContain('browser.tabs')
    const welcome = welcomeFrameSchema.parse(read('1.0/down/welcome.json'))
    expect(Object.keys(welcome)).toEqual(['type', 'protocol', 'features', 'capabilities'])
  })

  it('negotiate() picks the common minor of one major, either way round', () => {
    expect(negotiate('1.0', '1.4')).toEqual({
      ok: true,
      protocol: '1.0',
      features: featuresOf('1.0'),
    })
    expect(negotiate('1.4', '1.0')).toEqual({
      ok: true,
      protocol: '1.0',
      features: featuresOf('1.0'),
    })
    expect(negotiate('1.0', '1.0')).toMatchObject({ ok: true, protocol: '1.0' })
  })

  it('another major or an unreadable version is refused, never guessed', () => {
    expect(negotiate('1.0', '2.0')).toEqual({ ok: false, why: 'unsupported_major' })
    expect(negotiate('1.0', 'one')).toEqual({ ok: false, why: 'unreadable' })
  })

  it('the features of 1.0 are the frame types it defines; an unknown major has none', () => {
    expect(featuresOf('1.0')).toEqual(['hello', 'welcome', 'manifest', 'changed', 'rpc'])
    expect(featuresOf('1.9')).toEqual(featuresOf('1.6'))
    expect(featuresOf('2.0')).toEqual([])
  })

  it('1.1 only adds the quitting frame; a 1.0 device is never told of it', () => {
    expect(featuresOf('1.1')).toEqual([...featuresOf('1.0'), 'quitting'])
    expect(sansCapabilities(welcomeFor('1.1'))).toEqual(
      sansCapabilities(read('1.1/down/welcome.json')),
    )
    expect(welcomeFor('1.0')?.features).not.toContain('quitting')
  })

  it('1.2 only adds tab frames; a 1.1 device is never asked for them', () => {
    expect(featuresOf('1.2')).toEqual([...featuresOf('1.1'), 'frames'])
    expect(sansCapabilities(welcomeFor('1.2'))).toEqual(
      sansCapabilities(read('1.2/down/welcome.json')),
    )
    expect(welcomeFor('1.1')?.features).not.toContain('frames')
  })

  it('1.3 only adds the view host (browser.view, no frame type); a 1.2 device is never told of it', () => {
    expect(featuresOf('1.3')).toEqual([...featuresOf('1.2'), 'view'])
    expect(sansCapabilities(welcomeFor('1.3'))).toEqual(
      sansCapabilities(read('1.3/down/welcome.json')),
    )
    expect(welcomeFor('1.2')?.features).not.toContain('view')
  })

  it('1.4 only adds the agent session heartbeat and pty.plan (a launch grant redeemed for a plan); a 1.3 device is never sent either', () => {
    expect(featuresOf('1.4')).toEqual([...featuresOf('1.3'), 'agent_session.heartbeat', 'pty.plan'])
    expect(sansCapabilities(welcomeFrameSchema.parse(welcomeFor('1.4')))).toEqual(
      sansCapabilities(read('1.4/down/welcome.json')),
    )
    expect(welcomeFor('1.3')?.features).not.toContain('agent_session.heartbeat')
    expect(welcomeFor('1.3')?.features).not.toContain('pty.plan')
    expect(negotiate(PROTOCOL, '1.3')).toMatchObject({ ok: true, protocol: '1.3' })
  })

  it('1.5 only adds the folder reader (folder.read, held methods, no frame type); a 1.4 device is never told of it', () => {
    expect(featuresOf('1.5')).toEqual([...featuresOf('1.4'), 'folder'])
    expect(sansCapabilities(welcomeFrameSchema.parse(welcomeFor('1.5')))).toEqual(
      sansCapabilities(read('1.5/down/welcome.json')),
    )
    expect(welcomeFor('1.4')?.features).not.toContain('folder')
    expect(negotiate(PROTOCOL, '1.4')).toMatchObject({ ok: true, protocol: '1.4' })
  })

  it('1.6 only adds the input placer (canvas.inputs, a held method, no frame type); a 1.5 device is never told of it', () => {
    expect(featuresOf('1.6')).toEqual([...featuresOf('1.5'), 'inputs'])
    expect(welcomeFrameSchema.parse(welcomeFor('1.6'))).toEqual(read('1.6/down/welcome.json'))
    expect(welcomeFor('1.5')?.features).not.toContain('inputs')
    expect(negotiate(PROTOCOL, '1.5')).toMatchObject({ ok: true, protocol: '1.5' })
  })

  it('welcomeFor() answers a hello with the negotiated version and the catalog, and parses strictly', () => {
    const w = welcomeFor('1.0')
    // The catalog grows by minors; an older device drops an id it doesn't know.
    expect(sansCapabilities(welcomeFrameSchema.parse(w))).toEqual(
      sansCapabilities(read('1.0/down/welcome.json')),
    )
    expect(w?.capabilities).toEqual(
      Object.fromEntries(CAPABILITY_IDS.map((id) => [id, CAPABILITIES[id].version])),
    )
    expect(welcomeFor('2.0')).toBeNull()
  })

  it('an app on 1.0 talking to a server on 1.4 is served on 1.0’s features, no update demanded', () => {
    // The server runs negotiate(its own, the device's): a newer server never asks the app to move.
    const n = negotiate('1.4', '1.0')
    expect(n).toEqual({ ok: true, protocol: '1.0', features: featuresOf('1.0') })
    expect(welcomeFor('1.0')?.protocol).toBe('1.0')
  })
})
