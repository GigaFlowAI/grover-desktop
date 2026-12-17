import { join } from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import type { PtyChild, PtyLauncher } from './pty-process'
import type { MainToPty, PtyToMain } from './pty-host-protocol'

// One Electron utilityProcess per PTY, running `pty-entry.ts` (bundled as dist/pty-host.js beside
// main.js). node-pty loads only there. Its stdio is ignored: nothing a PTY prints may reach a log.
// Messages posted before the process has started wait for it.

/** The PTY process's bundle, beside main.js (scripts/bundle.cjs). */
export const ptyEntryPath = (): string => join(__dirname, 'pty-host.js')

/** The PTY process's own env: HOME and PATH only (the agent's comes in `open`). */
export function ptyProcessEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of ['HOME', 'PATH']) {
    const v = env[name]
    if (v) out[name] = v
  }
  return out
}

export function electronPtyLauncher(entry: string = ptyEntryPath()): PtyLauncher {
  return {
    launch(): PtyChild {
      const child: UtilityProcess = utilityProcess.fork(entry, [], {
        serviceName: 'Grover terminal',
        stdio: 'ignore',
        env: ptyProcessEnv(process.env),
      })
      let queue: MainToPty[] | null = []
      child.once('spawn', () => {
        const waiting = queue ?? []
        queue = null
        for (const m of waiting) child.postMessage(m)
      })
      const listeners = new Set<(m: PtyToMain) => void>()
      child.on('message', (m: unknown) => {
        for (const l of listeners) l(m as PtyToMain)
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
