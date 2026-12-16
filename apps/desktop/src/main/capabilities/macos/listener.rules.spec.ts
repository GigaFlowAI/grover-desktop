import { mkdtempSync, rmSync } from 'node:fs'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MESSAGES_PART_ID } from '@grover/device-protocol'
import {
  createListenerCheck,
  appPathFrom,
  listenerRequirement,
  loadListenerNative,
  partPathFrom,
  pinnedCertificate,
  socketFd,
  type ListenerNative,
} from './listener'

// the policy of the app's
// listener check, with a fake addon. The addon itself (Security.framework on a real socket) is
// tested in C on a Mac (`native/listener-check/build.sh --test`), and the signed build's real
// check is a deferred Mac check (status/phases/015.md).

const TEAM = 'ABCDE12345'
const DEV_ID = 'identifier "ai.trygrover.desktop.dev.messages" and certificate root = H"0a1b"'
const RELEASE_DR =
  'identifier "ai.trygrover.desktop.messages" and anchor apple generic and certificate leaf[subject.OU] = ABCDE12345'
// as codesign writes a self-signed certificate's pin (lower case hex).
const LOCAL = '0123456789ABCDEF0123456789ABCDEF01234567'
const LOCAL_DR = `identifier "ai.trygrover.desktop.messages" and certificate leaf = H"${LOCAL.toLowerCase()}"`

describe('the requirement the listener must satisfy', () => {
  it('a release app wants its part: the bundle id, Apple-issued, its own team, the part’s own requirement', () => {
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop', team: TEAM }, RELEASE_DR),
    ).toBe(
      `identifier "${MESSAGES_PART_ID}" and (${RELEASE_DR}) and anchor apple generic and certificate leaf[subject.OU] = "${TEAM}"`,
    )
    expect(MESSAGES_PART_ID).toBe('ai.trygrover.desktop.messages')
  })

  it('a dev app signed with the stable dev identity wants the dev part, pinned to its certificate', () => {
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop.dev', team: null }, DEV_ID),
    ).toBe(`identifier "ai.trygrover.desktop.dev.messages" and (${DEV_ID})`)
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop.dev', team: TEAM }, DEV_ID),
    ).toContain(`certificate leaf[subject.OU] = "${TEAM}"`)
  })

  it('a release app with no team wants its part signed with its own certificate', () => {
    const app = `identifier "ai.trygrover.desktop" and certificate leaf = H"${LOCAL.toLowerCase()}"`
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop', team: null }, LOCAL_DR, app),
    ).toBe(`identifier "${MESSAGES_PART_ID}" and (${LOCAL_DR}) and certificate leaf = H"${LOCAL}"`)
    // The part signed with another certificate, or either one ad hoc (no certificate): no one.
    const other = LOCAL_DR.replace(LOCAL.toLowerCase(), 'f'.repeat(40))
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop', team: null }, other, app),
    ).toBeNull()
    const adHoc = 'cdhash H"0123456789abcdef0123456789abcdef01234567"'
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop', team: null }, adHoc, app),
    ).toBeNull()
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop', team: null }, LOCAL_DR, adHoc),
    ).toBeNull()
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop', team: null }, LOCAL_DR, null),
    ).toBeNull()
    // A team, once there is one, is what is asked for.
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop', team: TEAM }, LOCAL_DR, app),
    ).toContain('anchor apple generic')
  })

  it('the pinned certificate of a requirement, leaf or root, upper case', () => {
    expect(pinnedCertificate(LOCAL_DR)).toBe(LOCAL)
    expect(
      pinnedCertificate(`identifier "x" and certificate root = H"${LOCAL.toLowerCase()}"`),
    ).toBe(LOCAL)
    expect(pinnedCertificate(RELEASE_DR)).toBeNull()
    expect(pinnedCertificate('certificate leaf = H"0a1b"')).toBeNull()
    expect(pinnedCertificate(null)).toBeNull()
  })

  it('anything else refuses every listener', () => {
    // A release app with no team and no certificate of its own to match: no one.
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop', team: null }, RELEASE_DR),
    ).toBe(null)
    // Unsigned, another app's identity, a team that isn't one, no part bundled, a broken one.
    expect(listenerRequirement(null, RELEASE_DR)).toBeNull()
    expect(
      listenerRequirement({ identifier: 'com.example.app', team: TEAM }, RELEASE_DR),
    ).toBeNull()
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop', team: 'x" or true' }, RELEASE_DR),
    ).toBeNull()
    expect(listenerRequirement({ identifier: 'ai.trygrover.desktop', team: TEAM }, null)).toBeNull()
    expect(
      listenerRequirement({ identifier: 'ai.trygrover.desktop', team: TEAM }, `${RELEASE_DR}\n`),
    ).toBeNull()
  })

  it('the part is the nested login item beside the app’s Resources', () => {
    expect(partPathFrom('/Applications/Grover.app/Contents/Resources')).toBe(
      '/Applications/Grover.app/Contents/Library/LoginItems/Grover.app',
    )
    expect(appPathFrom('/Applications/Grover.app/Contents/Resources')).toBe(
      '/Applications/Grover.app',
    )
  })
})

let dir = ''
let server: Server | null = null
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
  server = null
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})

/** A connected client socket on a real Unix socket in a temp folder. */
async function connected(): Promise<Socket> {
  dir = mkdtempSync(join(tmpdir(), 'grover-listener-'))
  const path = join(dir, 'control.sock')
  server = createServer((s) => s.on('error', () => undefined))
  await new Promise<void>((r) => server!.listen(path, r))
  const sock = createConnection(path)
  await new Promise<void>((r) => sock.on('connect', r))
  return sock
}

function fakeNative(over: Partial<ListenerNative> = {}): ListenerNative & { asked: string[] } {
  const asked: string[] = []
  return {
    asked,
    selfSigning: () => ({ identifier: 'ai.trygrover.desktop', team: TEAM }),
    designatedRequirement: () => RELEASE_DR,
    peerSatisfies: (fd, req) => {
      asked.push(`${typeof fd} ${req}`)
      return true
    },
    ...over,
  }
}

describe('the check on a connected socket', () => {
  it('the connected socket’s descriptor goes to the addon with the requirement', async () => {
    const sock = await connected()
    const native = fakeNative()
    const check = createListenerCheck({ native, partPath: '/p', log: () => undefined })
    expect(socketFd(sock)).toEqual(expect.any(Number))
    expect(check(sock)).toBe(true)
    expect(native.asked).toEqual([
      `number ${listenerRequirement({ identifier: 'ai.trygrover.desktop', team: TEAM }, RELEASE_DR)}`,
    ])
    sock.destroy()
  })

  it('a listener the addon refuses is refused', async () => {
    const sock = await connected()
    const check = createListenerCheck({
      native: fakeNative({ peerSatisfies: () => false }),
      partPath: '/p',
      log: () => undefined,
    })
    expect(check(sock)).toBe(false)
    sock.destroy()
  })

  it('no addon, no requirement, an addon that throws or no descriptor: refused, logged', async () => {
    const sock = await connected()
    const logs: string[] = []
    const log = (e: string): void => void logs.push(e)
    const cases: (ListenerNative | null)[] = [
      null,
      fakeNative({ selfSigning: () => null }),
      fakeNative({ designatedRequirement: () => null }),
      fakeNative({
        selfSigning: () => {
          throw new Error('Security.framework')
        },
      }),
      fakeNative({
        peerSatisfies: () => {
          throw new Error('getsockopt')
        },
      }),
    ]
    for (const native of cases)
      expect(createListenerCheck({ native, partPath: '/p', log })(sock)).toBe(false)
    const detached = { _handle: null } as unknown as Socket
    expect(createListenerCheck({ native: fakeNative(), partPath: '/p', log })(detached)).toBe(false)
    expect(logs).toEqual(Array<string>(5).fill('control_listener_unchecked'))
    sock.destroy()
  })

  it('the requirement is worked out once per run, from the bundled part', async () => {
    const sock = await connected()
    const paths: string[] = []
    const native = fakeNative({
      designatedRequirement: (p) => {
        paths.push(p)
        return RELEASE_DR
      },
    })
    const check = createListenerCheck({
      native,
      partPath: '/Grover.app/part',
      log: () => undefined,
    })
    check(sock)
    check(sock)
    expect(paths).toEqual(['/Grover.app/part'])
    sock.destroy()
  })

  it('with no team, the app’s own signature is read too, once, and must pin the part’s certificate', async () => {
    const sock = await connected()
    const paths: string[] = []
    const app = `identifier "ai.trygrover.desktop" and certificate leaf = H"${LOCAL}"`
    const native = fakeNative({
      selfSigning: () => ({ identifier: 'ai.trygrover.desktop', team: null }),
      designatedRequirement: (p) => {
        paths.push(p)
        return p === '/Grover.app' ? app : LOCAL_DR
      },
    })
    const check = createListenerCheck({
      native,
      partPath: '/Grover.app/part',
      appPath: '/Grover.app',
      log: () => undefined,
    })
    expect(check(sock)).toBe(true)
    check(sock)
    expect(paths).toEqual(['/Grover.app/part', '/Grover.app'])
    expect(native.asked[0]).toContain(`certificate leaf = H"${LOCAL}"`)
    sock.destroy()
  })

  it('an addon that is missing loads as none', () => {
    expect(loadListenerNative(join(tmpdir(), 'no-such-addon.node'))).toBeNull()
  })
})
