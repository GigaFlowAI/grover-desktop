import type { IpcError } from '../../contracts/ipc'
import type {
  ScreenArmed,
  ScreenDisplay,
  ScreenEnded,
  ScreenRect,
  ScreenStatus,
} from '../../contracts/screen'
import type { AccountReason } from '../shell/app-account'

// What the main process's `screen@1` answers, before the bridge's zod and frame check
// (`screen-share.ts` is the one real one; `unsupportedScreenBridge` is a shell without it).

export interface ScreenBridge {
  status(): Promise<ScreenStatus | IpcError>
  displays(): Promise<ScreenDisplay[] | IpcError>
  arm(id: string): Promise<ScreenArmed | IpcError>
  ownWindows(id: string): Promise<ScreenRect[] | IpcError>
  /** the page stopped its track (or gave up): every arm and track ends; nothing is told. */
  release(): Promise<null | IpcError>
  onEnded(fn: (why: ScreenEnded) => void): () => void
  /** The page's account (the one binding): another one, or a sign-out, ends every live track. */
  account(account: string | null, reason?: AccountReason): Promise<null | IpcError>
  /** The page went (navigation, reload, crash): its track went with it; nothing is told. */
  dropPage(): void
}

/** A shell with no screen capture here: every call answers `unsupported`, nothing is ever live. */
export function unsupportedScreenBridge(): ScreenBridge {
  const unsupported = (): Promise<IpcError> => Promise.resolve({ code: 'unsupported' })
  return {
    status: unsupported,
    displays: unsupported,
    arm: unsupported,
    ownWindows: unsupported,
    release: unsupported,
    onEnded: () => () => undefined,
    account: unsupported,
    dropPage: () => undefined,
  }
}
