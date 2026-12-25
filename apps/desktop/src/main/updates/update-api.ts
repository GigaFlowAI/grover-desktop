import type { UpdateRestarted, UpdateState } from '../../contracts/update'

// What the main process's `update@1` answers, before the bridge's zod and frame check
// (`update-flow.ts` is the one real one; `noUpdateBridge` is a shell that can't update itself).

/** What the person said a restart may cost. */
export interface RestartAgreed {
  readonly stopSessions: boolean
  readonly closeTabs: boolean
}

export interface UpdateBridge {
  /** The page draws the button (or stops). Until it does, nothing here looks for a release. */
  show(on: boolean): UpdateState
  /** "Update now": gets the update ready while Grover runs. */
  start(): UpdateState
  /** Quits, installs and opens again; refused while tabs are open or sessions run, unless the person agreed. */
  restart(agreed: RestartAgreed): Promise<UpdateRestarted>
  onChange(fn: (state: UpdateState) => void): () => void
  /** The page went (navigation, reload, crash): the next one says again that it draws the button. */
  dropPage(): void
  /** The window is up: an update that is waiting to hear this version works is told so. */
  opened(): void
}

/** A shell with no updates here: never anything newer, and nothing to restart. */
export function noUpdateBridge(): UpdateBridge {
  const none = (): UpdateState => ({ state: 'none' })
  return {
    show: none,
    start: none,
    restart: () => Promise.resolve({ answer: 'not_ready' }),
    onChange: () => () => undefined,
    dropPage: () => undefined,
    opened: () => undefined,
  }
}
