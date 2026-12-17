import type { PtyFolders } from './pty-folders'
import type { PtyOpen } from './pty-host-protocol'
import type { PtyLeftoverClear } from './pty-leftovers'

// What goes when a PTY ends, always in this order: what its agent left outside its folder
// (`pty-leftovers.ts`), then the folder. The folder is the record that something may be left: a
// quit or a crash between the two leaves it for the next launch's sweep, which clears both
// (`module.ts`); one whose folder went is still found there by its leftovers' names.

export interface PtyTidy {
  /** A quit: the leftovers at once (the agent was just killed), then the folder, nothing awaited. */
  now(id: string, open: PtyOpen): void
  /** An exit: the leftovers once the process group is gone, then the folder. */
  later(id: string, open: PtyOpen, pid: number): Promise<void>
}

export function ptyTidy(o: {
  readonly folders: PtyFolders
  readonly leftovers?: PtyLeftoverClear | undefined
  readonly log: (event: string) => void
}): PtyTidy {
  return {
    now(id, open) {
      try {
        o.leftovers?.now(open)
      } catch {
        o.log('pty_leftovers_failed')
      }
      o.folders.removeNow(id)
    },
    later: (id, open, pid) =>
      Promise.resolve()
        .then(() => o.leftovers?.whenGone(open, pid))
        .catch(() => o.log('pty_leftovers_failed'))
        .then(() => o.folders.remove(id))
        .catch(() => o.log('pty_folder_remove_failed')),
  }
}
