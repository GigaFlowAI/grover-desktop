import { CANVAS_ARG, canvasThreadIdSchema, canvasWords } from '../contracts/canvas-address'

// `window.groverCanvas`, the canvas page's only way out, built
// from what the preload hands in (the transport and the frame's user activation), so it runs in a
// plain Node spec. It exists only in the top frame of a view the main process started with
// `--grover-canvas=<threadId>`; `send` needs a real click (transient user activation), trims,
// takes 1–280 characters, and posts nothing else. The main process checks it all again.

export interface CanvasIo {
  /** `ipcRenderer.invoke` on the canvas page's channel. */
  send(words: string): Promise<unknown>
  /** `navigator.userActivation.isActive`: the person clicked or typed just now. */
  active(): boolean
}

export interface GroverCanvas {
  /** Posts `words` in the chat as the person who clicked; false when it was refused. */
  send(words: string): Promise<boolean>
}

/** the chat this canvas view was opened for, from its arguments, or null. */
export function canvasThreadArg(argv: readonly string[]): string | null {
  const prefix = `--${CANVAS_ARG}=`
  const a = argv.find((x) => x.startsWith(prefix))
  if (!a) return null
  const id = a.slice(prefix.length)
  return canvasThreadIdSchema.safeParse(id).success ? id : null
}

/** whether this frame gets `groverCanvas` at all: the canvas view's top frame only. */
export const exposesCanvas = (o: { threadId: string | null; isMainFrame: boolean }): boolean =>
  o.threadId !== null && o.isMainFrame

export function buildCanvasApi(io: CanvasIo): GroverCanvas {
  return {
    async send(raw) {
      // a timer, a load handler or a promise chain has no user activation.
      if (!io.active()) return false
      const words = canvasWords(raw)
      if (words === null) return false
      try {
        return (await io.send(words)) === true
      } catch {
        return false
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
