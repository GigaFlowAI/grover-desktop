import { CANVAS_ARG, canvasThreadIdSchema } from '../contracts/canvas-address'
import {
  canvasAck,
  canvasAckSchema,
  canvasSendSchema,
  canvasWords,
  type CanvasAckMessage,
} from '../contracts/canvas-protocol'

// the canvas page's way out. The page's own
// `groverCanvas.send` is the shim the serve route injects; on the desktop the shim hands its
// v1 `send` message to `window.groverCanvasHost.post`, built here from what the preload hands in
// (the IPC transport and the frame's user activation), so it runs in a plain Node spec. It exists
// only in the top frame of a view the main process started with `--grover-canvas=<threadId>`. It
// checks the activation here, in the preload's isolated world the page can't touch, and the words;
// main checks the rest again and answers the `ack`.

export interface CanvasIo {
  /** `ipcRenderer.invoke` on the canvas page's channel, with the v1 `send` message. */
  send(msg: unknown): Promise<unknown>
  /** `navigator.userActivation.isActive`: the person clicked or typed just now. */
  active(): boolean
}

/** the desktop's transport, `window.groverCanvasHost`. */
export interface GroverCanvasHost {
  /** Hands a v1 `send` to the host; the `ack`, or null for anything that is not a v1 `send`. */
  post(msg: unknown): Promise<CanvasAckMessage | null>
}

/** the chat this canvas view was opened for, from its arguments, or null. */
export function canvasThreadArg(argv: readonly string[]): string | null {
  const prefix = `--${CANVAS_ARG}=`
  const a = argv.find((x) => x.startsWith(prefix))
  if (!a) return null
  const id = a.slice(prefix.length)
  return canvasThreadIdSchema.safeParse(id).success ? id : null
}

/** whether this frame gets `groverCanvasHost`: the canvas view’s top frame only. */
export const exposesCanvas = (o: { threadId: string | null; isMainFrame: boolean }): boolean =>
  o.threadId !== null && o.isMainFrame

/** the transport the shim uses at the top level of a desktop canvas tab. */
export function buildCanvasHost(io: CanvasIo): GroverCanvasHost {
  return {
    async post(raw) {
      // a host answers a version (or anything) it doesn't know with nothing.
      const m = canvasSendSchema.safeParse(raw)
      if (!m.success) return null
      const no = canvasAck(m.data.id, false)
      // a timer, a load handler or a promise chain has no user activation.
      if (!io.active()) return no
      if (canvasWords(m.data.words) === null) return no
      try {
        const ack = canvasAckSchema.safeParse(await io.send(m.data))
        return ack.success && ack.data.id === m.data.id ? ack.data : no
      } catch {
        return no
      }
    },
  }
}

/** the WebRTC constructors a canvas page never gets. */
export const NO_WEBRTC = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel'] as const

/**
 * CSP cannot stop WebRTC and its ICE/STUN traffic never meets the request
 * guard, so the canvas page's own world loses the constructors before its scripts run (run there
 * by `contextBridge.executeInMainWorld`, hence self-contained). The partition's
 * `disable_non_proxied_udp` policy and dead proxy stay the wall for any way back to them.
 */
export function removeWebRtc(names: readonly string[]): void {
  const g = globalThis as Record<string, unknown>
  for (const n of names) {
    try {
      delete g[n]
    } catch {
      // not configurable: shadowed below
    }
    if (n in g)
      Object.defineProperty(g, n, { value: undefined, configurable: false, writable: false })
  }
}
