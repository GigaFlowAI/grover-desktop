// The account the main view's page last named through `app.account`, as one read-only hook other
// main-process modules follow (the person's browser tabs, Grover's work tabs). Only the app's
// account binding (`app-account.ts`) writes it: `app.account` sets it, the page going (`dropPage`)
// makes it unknown again. One binding, so PTYs and tabs can't disagree on who is signed in.

/** Unknown: the page went, or hasn't said yet. Known: its account, or null when signed out. */
export type PageAccount =
  { readonly known: false } | { readonly known: true; readonly account: string | null }

export const PAGE_ACCOUNT_UNKNOWN: PageAccount = { known: false }

/** What a reader gets: the current value, and each change after it. */
export interface PageAccountHook {
  currentAccount(): PageAccount
  onAccountChange(fn: (a: PageAccount) => void): () => void
}

/** The binding's own cell: the hook plus the one setter. */
export interface PageAccountCell extends PageAccountHook {
  set(a: PageAccount): void
}

/** The hook alone, as a new object: a reader can't reach `set`, even with a cast. */
export const readOnly = (cell: PageAccountHook): PageAccountHook => ({
  currentAccount: () => cell.currentAccount(),
  onAccountChange: (fn) => cell.onAccountChange(fn),
})

export function createPageAccount(): PageAccountCell {
  let now: PageAccount = PAGE_ACCOUNT_UNKNOWN
  const listeners = new Set<(a: PageAccount) => void>()
  return {
    currentAccount: () => now,
    onAccountChange(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    set(a) {
      now = a
      for (const l of [...listeners]) {
        try {
          l(a)
        } catch {
          // one reader's failure never stops the others or the account call
        }
      }
    },
  }
}
