import {
  CANVAS_TUNNEL_PATH,
  TUNNEL_FRAME_MAX,
  TUNNEL_LIMITS,
  TunnelReceiveCredit,
  TunnelSendCredit,
  encodeTunnelFrame,
  nextTunnelSeq,
  readTunnelFrame,
  tunnelKindFrom,
  tunnelPayloads,
  type TunnelFrame,
} from './canvas-tunnel'
import * as protocol from './index'

// the canvas tunnel's frames and credit, the
// rules the API and the desktop's tunnel client share. Invented session ids.
const SESSION = 'as_3f2b1c0d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const KB = 1024

describe('the canvas tunnel frames', () => {
  it('the tunnel is its own path beside the device socket, exported from the package', () => {
    expect(CANVAS_TUNNEL_PATH).toBe('/local/canvas-tunnel')
    expect(protocol.CANVAS_TUNNEL_PATH).toBe(CANVAS_TUNNEL_PATH)
    expect(protocol.encodeTunnelFrame).toBe(encodeTunnelFrame)
  })

  it('the limits are the design’s: 64 KB frames (the relay’s chunk), 256 KB a stream, 4 MB a tunnel, 64/16/8 streams, 2 and 4 MB/s up, idle 120 s, ping 30 s', () => {
    expect(TUNNEL_LIMITS).toEqual({
      // The stream relay's chunk, HOST_LINK_CHUNK_MAX.
      frameBytes: 64 * KB,
      streamWindowBytes: 256 * KB,
      tunnelInFlightBytes: 4 * KB * KB,
      streamsPerTunnel: 64,
      streamsPerCanvas: 16,
      streamsPerPerson: 8,
      canvasUpBytesPerSecond: 2 * KB * KB,
      tunnelUpBytesPerSecond: 4 * KB * KB,
      streamIdleMs: 120_000,
      pingMs: 30_000,
    })
    expect(TUNNEL_FRAME_MAX).toBe(9 + 64 * KB)
  })

  it('every kind round-trips as [kind u8][stream u32][seq u32][payload], big-endian', () => {
    const frames: TunnelFrame[] = [
      { kind: 'open', stream: 1, seq: 0, session: SESSION },
      { kind: 'data', stream: 7, seq: 1, bytes: new Uint8Array([1, 2, 3]) },
      { kind: 'credit', stream: 7, seq: 2, bytes: 256 * KB },
      { kind: 'end', stream: 7, seq: 3 },
      { kind: 'reset', stream: 7, seq: 4, reason: 'no-server' },
      { kind: 'reset', stream: 8, seq: 5, reason: 'not-yours' },
      { kind: 'reset', stream: 9, seq: 6, reason: 'too-many' },
      { kind: 'reset', stream: 0xffff_ffff, seq: 0xffff_ffff, reason: 'closed' },
      { kind: 'control', stream: 0, seq: 8, verb: 'restart', session: SESSION },
      { kind: 'control', stream: 0, seq: 9, verb: 'stop', session: SESSION },
    ]
    for (const f of frames) {
      const wire = encodeTunnelFrame(f)
      const back = readTunnelFrame(wire)
      expect(back).toEqual(f.kind === 'data' ? { ...f, bytes: f.bytes } : f)
    }
    const wire = encodeTunnelFrame({
      kind: 'data',
      stream: 0x01020304,
      seq: 0x0a0b0c0d,
      bytes: Uint8Array.of(9),
    })
    expect([...wire]).toEqual([2, 1, 2, 3, 4, 0x0a, 0x0b, 0x0c, 0x0d, 9])
    expect([...encodeTunnelFrame({ kind: 'credit', stream: 1, seq: 0, bytes: 65536 })]).toEqual([
      3, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0,
    ])
  })

  it('open names a session and nothing else: no host, no port; a session id outside the shape is refused both ways', () => {
    const open = encodeTunnelFrame({ kind: 'open', stream: 3, seq: 0, session: SESSION })
    expect(open.byteLength).toBe(9 + SESSION.length)
    for (const bad of ['', 'a b', '127.0.0.1:47100', 'as_x/../y', 'x'.repeat(101), 'é'])
      expect(() => encodeTunnelFrame({ kind: 'open', stream: 3, seq: 0, session: bad })).toThrow()
    const hostish = new Uint8Array([1, 0, 0, 0, 3, 0, 0, 0, 0, ...Buffer.from('127.0.0.1:47100')])
    expect(readTunnelFrame(hostish)).toBeNull()
  })

  it('a data frame carries 1 byte to 64 KB; more, none, or on stream 0 is refused (send throws, receive null)', () => {
    const max = new Uint8Array(64 * KB)
    expect(
      readTunnelFrame(encodeTunnelFrame({ kind: 'data', stream: 1, seq: 0, bytes: max })),
    ).toMatchObject({
      kind: 'data',
    })
    expect(() =>
      encodeTunnelFrame({ kind: 'data', stream: 1, seq: 0, bytes: new Uint8Array(64 * KB + 1) }),
    ).toThrow()
    expect(() =>
      encodeTunnelFrame({ kind: 'data', stream: 1, seq: 0, bytes: new Uint8Array(0) }),
    ).toThrow()
    expect(() =>
      encodeTunnelFrame({ kind: 'data', stream: 0, seq: 0, bytes: Uint8Array.of(1) }),
    ).toThrow()
    const big = new Uint8Array(9 + 64 * KB + 1)
    big[0] = 2
    big[4] = 1
    expect(readTunnelFrame(big)).toBeNull()
    expect(readTunnelFrame(Uint8Array.of(2, 0, 0, 0, 1, 0, 0, 0, 0))).toBeNull()
    expect(readTunnelFrame(Uint8Array.of(2, 0, 0, 0, 0, 0, 0, 0, 0, 7))).toBeNull()
  })

  it('malformed frames read as null and never throw; an unknown kind is counted, not read', () => {
    expect(readTunnelFrame(new Uint8Array(0))).toBeNull()
    expect(readTunnelFrame(Uint8Array.of(1, 0, 0, 0))).toBeNull()
    // Kind 0 is no kind.
    expect(readTunnelFrame(Uint8Array.of(0, 0, 0, 0, 1, 0, 0, 0, 0))).toBeNull()
    // Credit of 0 or not four bytes; end with a payload; a reset with no reason or two.
    expect(readTunnelFrame(Uint8Array.of(3, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0))).toBeNull()
    expect(readTunnelFrame(Uint8Array.of(3, 0, 0, 0, 1, 0, 0, 0, 0, 1))).toBeNull()
    expect(readTunnelFrame(Uint8Array.of(4, 0, 0, 0, 1, 0, 0, 0, 0, 1))).toBeNull()
    expect(readTunnelFrame(Uint8Array.of(5, 0, 0, 0, 1, 0, 0, 0, 0))).toBeNull()
    expect(readTunnelFrame(Uint8Array.of(5, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1))).toBeNull()
    // A reason a newer side added reads as closed (tolerant receive).
    expect(readTunnelFrame(Uint8Array.of(5, 0, 0, 0, 1, 0, 0, 0, 4, 9))).toEqual({
      kind: 'reset',
      stream: 1,
      seq: 4,
      reason: 'closed',
    })
    // Control off stream 0 is unreadable; a verb a newer API added is counted, not read.
    const ctl = encodeTunnelFrame({
      kind: 'control',
      stream: 0,
      seq: 0,
      verb: 'stop',
      session: SESSION,
    })
    const off = Uint8Array.from(ctl)
    off[4] = 1
    expect(readTunnelFrame(off)).toBeNull()
    const verb = Uint8Array.from(ctl)
    verb[9] = 9
    expect(readTunnelFrame(verb)).toEqual({ kind: 'unknown', stream: 0, seq: 0 })
    expect(readTunnelFrame(Uint8Array.of(42, 0, 0, 0, 5, 0, 0, 0, 7, 1, 2))).toEqual({
      kind: 'unknown',
      stream: 5,
      seq: 7,
    })
    // A view into a bigger buffer reads the same.
    const inner = encodeTunnelFrame({ kind: 'end', stream: 2, seq: 3 })
    const outer = new Uint8Array(inner.byteLength + 4)
    outer.set(inner, 2)
    expect(readTunnelFrame(outer.subarray(2, 2 + inner.byteLength))).toEqual({
      kind: 'end',
      stream: 2,
      seq: 3,
    })
  })

  it('open and control are the API’s only; the rest go both ways', () => {
    for (const k of ['open', 'data', 'credit', 'end', 'reset', 'control'] as const)
      expect(tunnelKindFrom(k, 'api')).toBe(true)
    expect(
      ['open', 'data', 'credit', 'end', 'reset', 'control'].filter((k) =>
        tunnelKindFrom(k as never, 'mac'),
      ),
    ).toEqual(['data', 'credit', 'end', 'reset'])
  })

  it('seq counts up from 0 and wraps at u32; bytes cut into 64 KB payloads', () => {
    expect(nextTunnelSeq(0)).toBe(1)
    expect(nextTunnelSeq(0xffff_ffff)).toBe(0)
    expect(tunnelPayloads(new Uint8Array(0))).toEqual([])
    expect(tunnelPayloads(new Uint8Array(64 * KB)).map((p) => p.byteLength)).toEqual([64 * KB])
    expect(tunnelPayloads(new Uint8Array(150 * KB)).map((p) => p.byteLength)).toEqual([
      64 * KB,
      64 * KB,
      22 * KB,
    ])
  })
})

describe('credit-based flow', () => {
  it('a sender starts with no credit, sends at most 64 KB a frame and never beyond credit; credit tops out at the 256 KB window', () => {
    const s = new TunnelSendCredit()
    expect(s.sendable(1)).toBe(0)
    s.granted(1, 100 * KB)
    expect(s.sendable(1)).toBe(64 * KB)
    s.sent(1, 64 * KB)
    expect(s.sendable(1)).toBe(36 * KB)
    s.sent(1, 36 * KB)
    expect(s.sendable(1)).toBe(0)
    s.granted(1, 10 * 1024 * KB)
    s.sent(1, 64 * KB)
    s.sent(1, 64 * KB)
    s.sent(1, 64 * KB)
    s.sent(1, 64 * KB)
    expect(s.sendable(1)).toBe(0)
    // Another stream's credit is its own; a dropped stream has none.
    expect(s.sendable(2)).toBe(0)
    s.granted(2, KB)
    s.drop(2)
    expect(s.sendable(2)).toBe(0)
  })

  it('a receiver grants at most 256 KB a stream and 4 MB a tunnel in flight; consumed bytes may be granted again', () => {
    const r = new TunnelReceiveCredit()
    expect(r.grantable(1)).toBe(256 * KB)
    r.grant(1, 300 * KB)
    expect(r.inFlight).toBe(256 * KB)
    expect(r.grantable(1)).toBe(0)
    expect(r.received(1, 64 * KB)).toBe(true)
    // Received but not consumed still counts.
    expect(r.grantable(1)).toBe(0)
    r.consumed(1, 64 * KB)
    expect(r.grantable(1)).toBe(64 * KB)
    // Sixteen streams fill the tunnel's 4 MB; the seventeenth waits.
    for (let s = 2; s <= 16; s++) r.grant(s, 256 * KB)
    expect(r.inFlight).toBe(4 * 1024 * KB - 64 * KB)
    r.grant(1, 64 * KB)
    expect(r.inFlight).toBe(4 * 1024 * KB)
    expect(r.grantable(17)).toBe(0)
    expect(r.windowOf(2)).toBe(256 * KB)
    // Dropping a stream gives back the credit it never used.
    expect(r.drop(2)).toBe(256 * KB)
    expect(r.grantable(17)).toBe(256 * KB)
  })

  it('data beyond the granted credit is the sender’s fault and is not booked', () => {
    const r = new TunnelReceiveCredit()
    expect(r.received(1, 1)).toBe(false)
    r.grant(1, 10)
    expect(r.received(1, 11)).toBe(false)
    expect(r.received(1, 10)).toBe(true)
    expect(r.received(1, 1)).toBe(false)
    r.consumed(1, 100)
    expect(r.inFlight).toBe(0)
    // A dropped stream's late reads book nothing.
    r.drop(1)
    r.consumed(1, 10)
    expect(r.inFlight).toBe(0)
    expect(r.windowOf(1)).toBe(0)
  })
})
