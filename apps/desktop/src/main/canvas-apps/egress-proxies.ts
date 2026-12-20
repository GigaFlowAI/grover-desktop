import { startEgressProxy, type EgressProxy, type EgressProxyDeps } from './egress-proxy'

// one egress proxy per
// canvas session, started before the session's server and stopped with it.

/** The proxies of every running canvas session: what `canvas@1` starts and stops. */
export interface EgressProxies {
  /** Starts the session's proxy (or returns the running one). Merge `env` into the app's env. */
  start(sessionId: string): Promise<EgressProxy>
  /** Stops the session's proxy, if any: call it when the session's server stops. */
  stop(sessionId: string): Promise<void>
  /** Stops every proxy (the desktop quits, the account changes). */
  stopAll(): Promise<void>
  /** The running ones: session id and port (for the seatbelt profile's one allowed port). */
  list(): { sessionId: string; port: number }[]
}

export function egressProxies(deps: EgressProxyDeps): EgressProxies {
  const starting = new Map<string, Promise<EgressProxy>>()
  const started = new Map<string, EgressProxy>()
  const stop = async (sessionId: string): Promise<void> => {
    const p = starting.get(sessionId)
    if (!p) return
    starting.delete(sessionId)
    started.delete(sessionId)
    const proxy = await p.catch(() => null)
    await proxy?.stop()
  }
  return {
    start: (sessionId) => {
      const existing = starting.get(sessionId)
      // A proxy stopped directly (not through here) is started again.
      if (existing && !started.get(sessionId)?.closed()) return existing
      starting.delete(sessionId)
      started.delete(sessionId)
      const p = startEgressProxy(sessionId, deps)
      starting.set(sessionId, p)
      p.then(
        (proxy) => {
          if (starting.get(sessionId) === p) started.set(sessionId, proxy)
        },
        () => {
          if (starting.get(sessionId) === p) starting.delete(sessionId)
        },
      )
      return p
    },
    stop,
    stopAll: async () => {
      await Promise.all([...starting.keys()].map(stop))
    },
    list: () => [...started.values()].map((p) => ({ sessionId: p.sessionId, port: p.port })),
  }
}
