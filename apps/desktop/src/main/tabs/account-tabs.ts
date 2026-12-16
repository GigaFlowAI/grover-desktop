import { createHash } from 'node:crypto'
import type { TabsPort } from '../../contracts/tabs'
import type { PageAccount, PageAccountHook } from '../session-host/page-account'
import type { WorkAccountFile } from './account-file'
import { HOST_PARTITION, partitionFor } from './partitions'
import { failure } from './tab-failure'

// Grover's work
// tabs and view sessions keep their sign-ins in `persist:grover-tabs-me`. That profile belongs to
// the Grover account the page names through `session.account` (read-only here, as the person's
// browser tabs read it). A different account (A to B, A to signed out, signed out to B), a
// 401 (the page names nobody), or a saved owner that is not the page's account at start is a
// boundary: the work tabs in the profile close and the profile is emptied, awaited, before any tab
// opens in it again. The owner is
// recorded only once the wipe succeeded (the record is removed first, so a crash mid-wipe wipes
// again at the next start); a failed wipe is tried again at the next call. The same account keeps
// the profile across a reload or a restart.

/** The key of an account: SHA-256 hex, so neither the file nor a log holds the id. */
export function workAccountKeyOf(account: string): string {
  return createHash('sha256').update(`grover-work-tabs-account:${account}`).digest('hex')
}

/** The tabs port, plus closing the tabs of one profile (the manager's). */
export interface ProfileTabs extends TabsPort {
  /** Closes every tab (and view page) in `partition`, telling listeners. */
  closeInPartition(partition: string): void
}

export interface AccountedTabs extends TabsPort {
  /** The page's account, from `session.account`; a boundary is run before this resolves. */
  account(a: PageAccount): Promise<void>
}

export interface AccountedTabsDeps {
  readonly tabs: ProfileTabs
  readonly file: WorkAccountFile
  /** Empties the profile's cookies, storage and auth cache; resolves when it is done. */
  readonly wipe: (partition: string) => Promise<void>
  /** An event code only. */
  readonly log?: (code: string) => void
}

type Want = { readonly known: false } | { readonly known: true; readonly key: string | null }

export function createAccountedTabs(d: AccountedTabsDeps): AccountedTabs {
  const log = (code: string): void => {
    try {
      d.log?.(code)
    } catch {
      // a failing logger never changes the answer
    }
  }
  let want: Want = { known: false }
  /** Whose sign-ins the profile holds: undefined until decided (no file, or not read). */
  let bound: string | null | undefined = d.file.read()
  /** False from a boundary's start until its wipe fully succeeded. */
  let clean = true
  let running: Promise<void> | null = null

  const owed = (): boolean => want.known && (!clean || bound !== want.key)

  const settle = async (): Promise<void> => {
    while (want.known && owed()) {
      const key = want.key
      clean = false
      d.tabs.closeInPartition(HOST_PARTITION)
      log('work_tabs_account_boundary')
      try {
        d.file.remove() // from here a restart wipes again, whatever happens below
        await d.wipe(HOST_PARTITION)
        d.file.write(key)
      } catch {
        log('work_tabs_wipe_failed') // tried again at the next call
        return
      }
      clean = true
      bound = key
    }
  }
  const reconcile = (): Promise<void> => {
    if (running) return running
    if (!owed()) return Promise.resolve()
    running = settle().finally(() => {
      running = null
    })
    return running
  }

  return {
    async account(a) {
      want = a.known
        ? { known: true, key: a.account === null ? null : workAccountKeyOf(a.account) }
        : a
      if (owed()) d.tabs.closeInPartition(HOST_PARTITION) // nothing keeps running over the wipe
      await reconcile()
    },
    async open(input, options) {
      const partition = options?.partition ?? partitionFor(input.profile)
      if (partition === HOST_PARTITION) {
        // A tab opens in the profile only once the wipe it is owed has finished.
        await reconcile()
        if (running || owed()) return failure('busy')
      }
      return d.tabs.open(input, options)
    },
    list: () => d.tabs.list(),
    show: (id, rect) => d.tabs.show(id, rect),
    hide: (id) => d.tabs.hide(id),
    close: (id) => d.tabs.close(id),
    act: (id, action) => d.tabs.act(id, action),
    snapshot: (id) => d.tabs.snapshot(id),
    capture: (id, options) => d.tabs.capture(id, options),
    input: (id, event) => d.tabs.input(id, event),
    events: (l) => d.tabs.events(l),
    onInput: (l) => d.tabs.onInput(l),
    isViewPage: (id) => d.tabs.isViewPage(id),
  }
}

/** The shell's binding: the work tabs follow the page's account, from now on. */
export function followWorkAccount(hook: PageAccountHook, tabs: AccountedTabs): () => void {
  const stop = hook.onAccountChange((a) => void tabs.account(a))
  void tabs.account(hook.currentAccount())
  return stop
}
