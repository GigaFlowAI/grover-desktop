import type { IpcError } from '../../contracts/ipc'
import type { PtyBridge } from './pty-bridge'

/** A shell with no PTYs here: every call answers `unsupported`, and nothing is ever live. */
export function unsupportedPtyBridge(): PtyBridge {
  const unsupported = (): Promise<IpcError> => Promise.resolve({ code: 'unsupported' })
  return {
    probe: unsupported,
    spawn: unsupported,
    attach: unsupported,
    write: unsupported,
    resize: unsupported,
    chat: unsupported,
    kill: unsupported,
    list: unsupported,
    ack: unsupported,
    account: unsupported,
    onData: () => () => undefined,
    onExit: () => () => undefined,
    onSignal: () => () => undefined,
    dropPage: () => undefined,
    killAll: () => Promise.resolve(),
    liveIds: () => [],
    canvasOf: () => null,
  }
}
