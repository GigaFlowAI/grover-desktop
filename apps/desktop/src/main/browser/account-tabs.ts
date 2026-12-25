import { createHash } from 'node:crypto'
import type { BrowserChanged } from '../../contracts/bridge'
import type { PageAccount, PageAccountHook } from '../shell/page-account'
import type { BrowserStore } from './browser-store'
import type { AccountTabs, PersonFailure, PersonTabsCore } from './person-view'

// the person's browser tabs belong to the
// Grover account that opened them, never to whoever holds the session cookie next. The account is
// the one `app.account` names (`shell/page-account.ts`, read-only here), kept as a
// SHA-256 key (never the raw id). Until the page names it, and while a boundary's wipe runs, every
// browser@1 call answers nothing: no tab listed, none opened or shown. A different account (A to B,
// A to signed out, signed out to B), or a saved file of another account at start, is a boundary:
// everything is wiped first, and the new account is recorded only once the wipe succeeded (a
// failed one is tried again at the next call). The same account keeps its tabs, across a reload
// or a restart.

/** the account's key: SHA-256 hex of its id, so neither the file nor a log holds the id. */
export function accountKeyOf(account: string): string {
  return createHash('sha256').update(`grover-browser-account:${account}`).digest('hex')
}

/** Not ready: a key that isn't known, or isn't the one the tabs belong to (yet). */
type Want = { readonly known: false } | { readonly known: true; readonly key: string | null }

const keyOf = (a: PageAccount): Want =>
  a.known ? { known: true, key: a.account === null ? null : accountKeyOf(a.account) } : a

const BUSY: PersonFailure = { code: 'busy' }
const NOT_FOUND: PersonFailure = { code: 'not_found' }

export interface AccountTabsDeps {
  readonly tabs: PersonTabsCore
  readonly store?: BrowserStore
  /** An event code only. */
  readonly log?: (code: string) => void
}

export function createAccountTabs(d: AccountTabsDeps): AccountTabs {
  const { tabs } = d
  const log = (code: string): void => {
    try {
      d.log?.(code)
    } catch {
      // a failing logger never changes the answer
    }
  }
  let want: Want = { known: false }
  /** Whose tabs the manager and the file hold: undefined until decided this run. */
  let bound: string | null | undefined = undefined
  /** False from a wipe's start until it fully succeeded: the old account's data may be left. */
  let clean = true
  let running: Promise<void> | null = null

  /** Whether the tabs are still owed a boundary for the page's account. */
  const owed = (): boolean => want.known && (!clean || bound !== want.key)
  const ready = (): boolean => want.known && want.key !== null && !owed() && running === null

  /** At start, the same account's saved tabs come back, at once; true when they did. */
  const restoreMatch = (key: string | null): boolean => {
    if (bound !== undefined || key === null) return false
    const saved = d.store?.load()
    if (saved?.account !== key) return false
    tabs.restore(saved.tabs)
    d.store?.bind(key, saved.tabs)
    bound = key
    return true
  }
  /** A boundary: wipe, then record the account; again while the page's account keeps changing. */
  const settle = async (): Promise<void> => {
    while (want.known && owed()) {
      const key = want.key
      clean = false
      tabs.hideAll()
      log('browser_account_boundary')
      if (!(await tabs.wipeAll())) {
        log('browser_account_wipe_failed') // tried again at the next call
        return
      }
      clean = true
      d.store?.bind(key, {})
      bound = key
    }
  }
  const reconcile = (): Promise<void> => {
    if (running) return running
    if (!want.known || !owed()) return Promise.resolve()
    if (clean && restoreMatch(want.key)) return Promise.resolve()
    running = settle().finally(() => {
      running = null
    })
    return running
  }
  /** Answered for the bound account only; a boundary still owed is tried again here. */
  const gate = <R>(no: R, fn: () => R): R => {
    if (ready()) return fn()
    void reconcile()
    return no
  }

  return {
    async account(a) {
      want = keyOf(a)
      if (!want.known) return tabs.hideAll() // the page went: nothing over the next one
      if (owed()) tabs.hideAll()
      await reconcile()
    },
    list: (threadId) => gate([], () => tabs.list(threadId)),
    awake: () => (ready() ? tabs.awake() : 0),
    open: (o) => gate<ReturnType<AccountTabs['open']>>(BUSY, () => tabs.open(o)),
    navigate: (id, url) => gate<PersonFailure | null>(NOT_FOUND, () => tabs.navigate(id, url)),
    back: (id) => gate<PersonFailure | null>(NOT_FOUND, () => tabs.back(id)),
    forward: (id) => gate<PersonFailure | null>(NOT_FOUND, () => tabs.forward(id)),
    reload: (id) => gate<PersonFailure | null>(NOT_FOUND, () => tabs.reload(id)),
    stop: (id) => gate<PersonFailure | null>(NOT_FOUND, () => tabs.stop(id)),
    show: (id, rect) => gate<PersonFailure | null>(NOT_FOUND, () => tabs.show(id, rect)),
    hide: (id) => gate<PersonFailure | null>(NOT_FOUND, () => tabs.hide(id)),
    close: (id) => gate<PersonFailure | null>(NOT_FOUND, () => tabs.close(id)),
    hideAll: () => tabs.hideAll(),
    onChange(fn) {
      // Only the bound account's tabs reach the page; nothing at all (not even a chat's id) while
      // the account is unknown or a boundary runs. The next page lists afresh.
      return tabs.onChange((e: BrowserChanged) => {
        if (ready()) fn(e)
      })
    },
    dispose: () => tabs.dispose(),
  }
}

/** The shell's binding: the tabs follow the page's account, from now on. */
export function followPageAccount(hook: PageAccountHook, tabs: AccountTabs): () => void {
  const stop = hook.onAccountChange((a) => void tabs.account(a))
  void tabs.account(hook.currentAccount())
  return stop
}
