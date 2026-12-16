import { runHostProgram } from './host-program'
import { NodePtySource } from './node-pty-source'
import type { HostSide, MainToHost } from './protocol'

// the entry of one session's host process, an Electron
// utilityProcess that main forks per session (`electron-launcher.ts`). Bundled on its own as
// `dist/session-host.js` (scripts/bundle.cjs), with node-pty left external: this bundle and the
// host program are the only code that loads it. Nothing here logs or writes to stdio.

interface ParentPort {
  postMessage(message: unknown): void
  on(event: 'message', listener: (e: { data: unknown }) => void): void
  off(event: 'message', listener: (e: { data: unknown }) => void): void
}

/** How long the process lingers after its session ends, so its last messages reach main. */
const LINGER_MS = 1_000

const parent = (process as unknown as { parentPort?: ParentPort }).parentPort
if (parent) {
  const port: HostSide = {
    post: (message) => parent.postMessage(message),
    onMessage(fn) {
      const listener = (e: { data: unknown }): void => fn(e.data as MainToHost)
      parent.on('message', listener)
      return () => parent.off('message', listener)
    },
  }
  const { ended } = runHostProgram({ port, source: new NodePtySource() })
  void ended.then(() => setTimeout(() => process.exit(0), LINGER_MS).unref())
}
