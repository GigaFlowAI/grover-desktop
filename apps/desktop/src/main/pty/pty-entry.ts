import { ensureSpawnHelper, loadNodePty } from './node-pty'
import type { MainToPty, PtyHostSide } from './pty-host-protocol'
import { runPtyProgram } from './pty-program'

// The entry of one PTY's process, an Electron utilityProcess that main forks per PTY
// (`pty-launcher.ts`). Bundled on its own as `dist/pty-host.js` (scripts/bundle.cjs), with node-pty
// left external: this bundle is the only code of `pty@1` that loads it. Nothing here logs or writes
// to stdio.

interface ParentPort {
  postMessage(message: unknown): void
  on(event: 'message', listener: (e: { data: unknown }) => void): void
  off(event: 'message', listener: (e: { data: unknown }) => void): void
}

/** How long the process lingers after its PTY ends, so its last messages reach main. */
const LINGER_MS = 1_000

const parent = (process as unknown as { parentPort?: ParentPort }).parentPort
if (parent) {
  const port: PtyHostSide = {
    post: (message) => parent.postMessage(message),
    onMessage(fn) {
      const listener = (e: { data: unknown }): void => fn(e.data as MainToPty)
      parent.on('message', listener)
      return () => parent.off('message', listener)
    },
  }
  const { ended } = runPtyProgram({ port, pty: loadNodePty, prepare: () => ensureSpawnHelper() })
  void ended.then(() => setTimeout(() => process.exit(0), LINGER_MS).unref())
}
