// the canvas tunnel, a WebSocket
// the desktop opens to `/local/canvas-tunnel` with its device access token, separate from the
// JSON device socket. It carries HTTP byte streams from the API to a canvas app's server on the
// Mac, in binary frames shaped like the stream relay's chunks (`host-link.ts`: `[kind u8][seq
// u32][≤64 KB]`) with a stream id after the kind:
//
//   [kind u8][stream u32 BE][seq u32 BE][payload]
//
//   kind  dir         payload                       rule
//   open  API → Mac   session id (ASCII)            no host, no port: the desktop picks the session's own loopback port
//   data  both        1..64 KB of bytes             never beyond the credit the other side granted
//   credit both       u32 bytes granted             the receiver grants as it consumes; a stream starts at 0 both ways
//   end   both        (none)                        half-close
//   reset both        u8 reason                     no-server · not-yours · too-many · closed
//   control API → Mac [u8 verb][session id]          restart · stop; stream 0
//
// `seq` counts every frame one side sends on one socket, from 0 (as the relay's chunks do): a gap
// or a repeat is a broken socket. Stream 0 is the control stream; the API numbers streams from 1.
// The rules here are shared by the API and the desktop's tunnel client: the codec, the limits,
// and the two credit books (the sender's and the receiver's). Nothing here touches a socket, a
// clock or a log, and nothing here reads a payload's content.

/** the tunnel's path under the API (beside `/local/socket`). */
export const CANVAS_TUNNEL_PATH = '/local/canvas-tunnel'

/** the tunnel's numbers, one source for both ends. */
export const TUNNEL_LIMITS = {
  /** The largest payload of one frame (the relay's chunk, `HOST_LINK_CHUNK_MAX`). */
  frameBytes: 64 * 1024,
  /** Per stream: bytes granted and not yet consumed, at most. */
  streamWindowBytes: 256 * 1024,
  /** Per tunnel: bytes in flight (granted and not yet consumed) over all its streams, at most. */
  tunnelInFlightBytes: 4 * 1024 * 1024,
  /** Open streams on one tunnel. */
  streamsPerTunnel: 64,
  /** Open streams to one canvas. */
  streamsPerCanvas: 16,
  /** Open streams for one viewer, counted by person (a member gets a new view token at each open). */
  streamsPerPerson: 8,
  /** Bytes a second from the Mac (its owner's upload) for one canvas. */
  canvasUpBytesPerSecond: 2 * 1024 * 1024,
  /** Bytes a second from the Mac for the whole tunnel. */
  tunnelUpBytesPerSecond: 4 * 1024 * 1024,
  /** A stream with no frame either way this long is reset (the load balancer's idle timeout). */
  streamIdleMs: 120_000,
  /** WebSocket pings, under the load balancer's idle timeout (as `/local/socket`). */
  pingMs: 30_000,
} as const

/** The header: kind, stream, seq. */
export const TUNNEL_HEADER_BYTES = 9
/** The largest frame on the wire. */
export const TUNNEL_FRAME_MAX = TUNNEL_HEADER_BYTES + TUNNEL_LIMITS.frameBytes
/** The largest stream id (u32). */
export const TUNNEL_STREAM_MAX = 0xffff_ffff

export const TUNNEL_FRAME_KINDS = ['open', 'data', 'credit', 'end', 'reset', 'control'] as const
export type TunnelFrameKind = (typeof TUNNEL_FRAME_KINDS)[number]

/** Why a stream was reset. */
export const TUNNEL_RESET_REASONS = ['no-server', 'not-yours', 'too-many', 'closed'] as const
export type TunnelResetReason = (typeof TUNNEL_RESET_REASONS)[number]

/** The `CanvasUpstream.restart` verb, and `stop` when the session ends. */
export const TUNNEL_CONTROL_VERBS = ['restart', 'stop'] as const
export type TunnelControlVerb = (typeof TUNNEL_CONTROL_VERBS)[number]

/** An `agent_session` id as the tunnel carries it (ASCII, as the stream gateways accept it). */
export const TUNNEL_SESSION_ID = /^[A-Za-z0-9_-]{1,100}$/

export type TunnelFrame =
  | {
      readonly kind: 'open'
      readonly stream: number
      readonly seq: number
      readonly session: string
    }
  | {
      readonly kind: 'data'
      readonly stream: number
      readonly seq: number
      readonly bytes: Uint8Array
    }
  | {
      readonly kind: 'credit'
      readonly stream: number
      readonly seq: number
      readonly bytes: number
    }
  | { readonly kind: 'end'; readonly stream: number; readonly seq: number }
  | {
      readonly kind: 'reset'
      readonly stream: number
      readonly seq: number
      readonly reason: TunnelResetReason
    }
  | {
      readonly kind: 'control'
      readonly stream: 0
      readonly seq: number
      readonly verb: TunnelControlVerb
      readonly session: string
    }

/** A frame of a kind this side doesn't know: counted (its seq), otherwise ignored. */
export interface UnknownTunnelFrame {
  readonly kind: 'unknown'
  readonly stream: number
  readonly seq: number
}

const KIND_BYTE: Readonly<Record<TunnelFrameKind, number>> = {
  open: 1,
  data: 2,
  credit: 3,
  end: 4,
  reset: 5,
  control: 6,
}
const BYTE_KIND: Readonly<Record<number, TunnelFrameKind>> = Object.fromEntries(
  Object.entries(KIND_BYTE).map(([k, b]) => [b, k as TunnelFrameKind]),
)

const isU32 = (n: number): boolean => Number.isInteger(n) && n >= 0 && n <= TUNNEL_STREAM_MAX

function ascii(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i)
  return out
}

function fromAscii(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return s
}

function payloadOf(f: TunnelFrame): Uint8Array {
  switch (f.kind) {
    case 'open':
      if (f.stream === 0 || !TUNNEL_SESSION_ID.test(f.session)) throw new Error('bad open')
      return ascii(f.session)
    case 'data':
      if (
        f.stream === 0 ||
        f.bytes.byteLength === 0 ||
        f.bytes.byteLength > TUNNEL_LIMITS.frameBytes
      )
        throw new Error('bad data')
      return f.bytes
    case 'credit': {
      if (f.stream === 0 || !isU32(f.bytes) || f.bytes === 0) throw new Error('bad credit')
      const out = new Uint8Array(4)
      new DataView(out.buffer).setUint32(0, f.bytes)
      return out
    }
    case 'end':
      if (f.stream === 0) throw new Error('bad end')
      return new Uint8Array(0)
    case 'reset': {
      const code = TUNNEL_RESET_REASONS.indexOf(f.reason)
      if (f.stream === 0 || code < 0) throw new Error('bad reset')
      return Uint8Array.of(code)
    }
    case 'control': {
      const verb = TUNNEL_CONTROL_VERBS.indexOf(f.verb)
      if (f.stream !== 0 || verb < 0 || !TUNNEL_SESSION_ID.test(f.session))
        throw new Error('bad control')
      const s = ascii(f.session)
      const out = new Uint8Array(1 + s.byteLength)
      out[0] = verb
      out.set(s, 1)
      return out
    }
  }
}

/** a frame on the wire; refused (throws) unless well formed (strict send). */
export function encodeTunnelFrame(f: TunnelFrame): Uint8Array {
  if (!isU32(f.stream) || !isU32(f.seq)) throw new Error('bad header')
  const payload = payloadOf(f)
  const out = new Uint8Array(TUNNEL_HEADER_BYTES + payload.byteLength)
  const v = new DataView(out.buffer)
  v.setUint8(0, KIND_BYTE[f.kind])
  v.setUint32(1, f.stream)
  v.setUint32(5, f.seq)
  out.set(payload, TUNNEL_HEADER_BYTES)
  return out
}

/**
 * the inverse of `encodeTunnelFrame` (tolerant receive): null for bytes that are not a
 * well-formed frame; a kind this side doesn't know is `unknown` (its seq still counts). Never throws.
 * A data frame's bytes are a view of `b`, not a copy.
 */
export function readTunnelFrame(b: Uint8Array): TunnelFrame | UnknownTunnelFrame | null {
  if (b.byteLength < TUNNEL_HEADER_BYTES || b.byteLength > TUNNEL_FRAME_MAX) return null
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const stream = v.getUint32(1)
  const seq = v.getUint32(5)
  const p = b.subarray(TUNNEL_HEADER_BYTES)
  const kind = BYTE_KIND[v.getUint8(0)]
  if (!kind) return v.getUint8(0) === 0 ? null : { kind: 'unknown', stream, seq }
  if (kind === 'control') {
    const verb = TUNNEL_CONTROL_VERBS[p[0] ?? 255]
    const session = fromAscii(p.subarray(1))
    if (stream !== 0 || p.byteLength < 2 || !TUNNEL_SESSION_ID.test(session)) return null
    // A verb a newer API added: counted, not read (tolerant receive).
    return verb ? { kind, stream: 0, seq, verb, session } : { kind: 'unknown', stream, seq }
  }
  if (stream === 0) return null
  switch (kind) {
    case 'open': {
      const session = fromAscii(p)
      return TUNNEL_SESSION_ID.test(session) ? { kind, stream, seq, session } : null
    }
    case 'data':
      return p.byteLength > 0 ? { kind, stream, seq, bytes: p } : null
    case 'credit': {
      if (p.byteLength !== 4) return null
      const bytes = new DataView(p.buffer, p.byteOffset, 4).getUint32(0)
      return bytes > 0 ? { kind, stream, seq, bytes } : null
    }
    case 'end':
      return p.byteLength === 0 ? { kind, stream, seq } : null
    case 'reset': {
      if (p.byteLength !== 1) return null
      // A reason a newer side added reads as `closed` (tolerant receive).
      return { kind, stream, seq, reason: TUNNEL_RESET_REASONS[p[0] ?? 255] ?? 'closed' }
    }
  }
}

/** which side may send a kind (`open` and `control` are the API's only). */
export function tunnelKindFrom(kind: TunnelFrameKind, from: 'api' | 'mac'): boolean {
  return from === 'api' || (kind !== 'open' && kind !== 'control')
}

/** The seq after `n` (u32, wrapping). */
export const nextTunnelSeq = (n: number): number => (n + 1) >>> 0

/** bytes cut into data payloads of at most 64 KB (none for no bytes). */
export function tunnelPayloads(bytes: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = []
  for (let at = 0; at < bytes.byteLength; at += TUNNEL_LIMITS.frameBytes)
    out.push(bytes.subarray(at, at + TUNNEL_LIMITS.frameBytes))
  return out
}

/**
 * the sender's book. Nothing is sent beyond credit: a stream starts with none, and the
 * other side's `credit` frames add to it (never above the stream window; more is ignored).
 */
export class TunnelSendCredit {
  private readonly credit = new Map<number, number>()

  /** A `credit` frame for the stream. */
  granted(stream: number, bytes: number): void {
    const now = this.credit.get(stream) ?? 0
    this.credit.set(stream, Math.min(TUNNEL_LIMITS.streamWindowBytes, now + Math.max(0, bytes)))
  }

  /** How many bytes the next data frame on the stream may carry (0: wait for credit). */
  sendable(stream: number): number {
    return Math.min(this.credit.get(stream) ?? 0, TUNNEL_LIMITS.frameBytes)
  }

  /** A data frame went: its bytes come off the credit. */
  sent(stream: number, bytes: number): void {
    this.credit.set(stream, Math.max(0, (this.credit.get(stream) ?? 0) - bytes))
  }

  /** The stream ended or was reset. */
  drop(stream: number): void {
    this.credit.delete(stream)
  }
}

/**
 * the receiver's book. A stream's window is the credit it granted and hasn't received
 * plus the bytes received and not yet consumed; at most 256 KB a stream and 4 MB over the tunnel.
 * A data frame beyond the stream's open credit is the sender's fault (`received` is false).
 */
export class TunnelReceiveCredit {
  private readonly open = new Map<number, number>()
  private readonly held = new Map<number, number>()
  private total = 0

  /** Granted and unused plus received and unconsumed, over every stream. */
  get inFlight(): number {
    return this.total
  }

  /** How much more may be granted on the stream now. */
  grantable(stream: number): number {
    const window = (this.open.get(stream) ?? 0) + (this.held.get(stream) ?? 0)
    return Math.max(
      0,
      Math.min(
        TUNNEL_LIMITS.streamWindowBytes - window,
        TUNNEL_LIMITS.tunnelInFlightBytes - this.total,
      ),
    )
  }

  /** A `credit` frame is sent for `bytes` (at most `grantable`). */
  grant(stream: number, bytes: number): void {
    const n = Math.max(0, Math.min(bytes, this.grantable(stream)))
    this.open.set(stream, (this.open.get(stream) ?? 0) + n)
    if (!this.held.has(stream)) this.held.set(stream, 0)
    this.total += n
  }

  /** A data frame came: false when it is beyond the credit granted (nothing is booked then). */
  received(stream: number, bytes: number): boolean {
    const open = this.open.get(stream) ?? 0
    if (bytes > open) return false
    this.open.set(stream, open - bytes)
    this.held.set(stream, (this.held.get(stream) ?? 0) + bytes)
    return true
  }

  /** Received and not yet consumed, on one stream. */
  heldOf(stream: number): number {
    return this.held.get(stream) ?? 0
  }

  /** Granted and unused plus received and unconsumed, on one stream. */
  windowOf(stream: number): number {
    return (this.open.get(stream) ?? 0) + (this.held.get(stream) ?? 0)
  }

  /** Bytes the stream's reader took: they may be granted again (a dropped stream: nothing). */
  consumed(stream: number, bytes: number): void {
    const held = this.held.get(stream)
    if (held === undefined) return
    const n = Math.max(0, Math.min(bytes, held))
    this.held.set(stream, held - n)
    this.total -= n
  }

  /** The stream ended or was reset: its window leaves the tunnel's. The credit it never used. */
  drop(stream: number): number {
    const unused = this.open.get(stream) ?? 0
    this.total -= unused + (this.held.get(stream) ?? 0)
    this.open.delete(stream)
    this.held.delete(stream)
    return unused
  }
}
