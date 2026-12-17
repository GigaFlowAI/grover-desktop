import { ensureSpawnHelper, loadNodePty } from './node-pty'
import type { MainToPty, PtyHostSide } from './pty-host-protocol'
import { runPtyProgram } from './pty-program'

// Tests only: the PTY program as the specs run it, in a Node child of its own (bundled by
// `testing.ts`, forked with Node's IPC in place of Electron's utilityProcess), over real node-pty.
// Never bundled into the app (scripts/bundle.cjs names its entries).

const send = process.send?.bind(process)
if (send) {
  const port: PtyHostSide = {
    post: (message) => void send(message),
    onMessage(fn) {
      const listener = (m: unknown): void => fn(m as MainToPty)
      process.on('message', listener)
      return () => void process.off('message', listener)
    },
  }
  const { ended } = runPtyProgram({ port, pty: loadNodePty, prepare: () => ensureSpawnHelper() })
  void ended.then(() =>
    setTimeout(() => {
      process.disconnect?.()
      process.exit(0)
    }, 200).unref(),
  )
}
