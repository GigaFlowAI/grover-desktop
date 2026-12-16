import { join } from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import type { HostLauncher, LaunchedHost } from './local-host'
import type { HostToMain, MainToHost } from './protocol'

// one Electron utilityProcess per session, running the host
// program (`host-entry.ts`, bundled as dist/session-host.js beside main.js). node-pty loads only
// there. Its stdio is ignored: the host program writes nothing to it, and nothing a session prints
// may reach a log. Messages posted before the process has started wait for it.

/** The host program's bundle, beside main.js (scripts/bundle.cjs). */
export const hostEntryPath = (): string => join(__dirname, 'session-host.js')

/** The host process's own env: HOME and PATH only. */
export function hostProcessEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of ['HOME', 'PATH']) {
    const v = env[name]
    if (v) out[name] = v
  }
  return out
}

export function electronLauncher(entry: string = hostEntryPath()): HostLauncher {
  return {
    launch(): LaunchedHost {
      const child: UtilityProcess = utilityProcess.fork(entry, [], {
        serviceName: 'Grover agent session',
        stdio: 'ignore',
        // The host program needs nothing of main's env; the agent's own env comes in `open`.
        env: hostProcessEnv(process.env),
      })
      let queue: MainToHost[] | null = []
      child.once('spawn', () => {
        const waiting = queue ?? []
        queue = null
        for (const m of waiting) child.postMessage(m)
      })
      const listeners = new Set<(m: HostToMain) => void>()
      child.on('message', (m: unknown) => {
        for (const l of listeners) l(m as HostToMain)
      })
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
      return {
        port: {
          post(m) {
            if (queue) queue.push(m)
            else child.postMessage(m)
          },
          onMessage(fn) {
            listeners.add(fn)
            return () => listeners.delete(fn)
          },
        },
        kill: () => void child.kill(),
        exited,
      }
    },
  }
}
