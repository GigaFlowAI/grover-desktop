import type { IpcError } from '../../contracts/ipc'
import { createPageAccount, readOnly, type PageAccountHook } from './page-account'

// The page's one account binding. `app.account` (app@1) sets it: the account the main view's
// page is signed in as, or null when it signed out. Every area that keeps something per account
// follows this one binding, so none can disagree on who is signed in: the PTYs (another account,
// or a sign-out, ends the previous one's), and the person's browser tabs and Grover's work tabs
// (read-only, through `pageAccount`). A null with reason `unauthorized` (a refused call sent the
// page to sign in) ends nothing. The page going (navigation, a crash) makes the account unknown
// and drops its attachments; nothing ends.

export type AccountReason = 'signed_out' | 'unauthorized'

/** An area that follows the binding. */
export interface AccountFollower {
  account(account: string | null, reason?: AccountReason): Promise<null | IpcError>
  dropPage(): void
}

export interface AppAccount {
  set(account: string | null, reason?: AccountReason): Promise<null | IpcError>
  dropPage(): void
  /** The binding, read-only: the current value and each change. */
  readonly pageAccount: PageAccountHook
}

/** Only an exact `unauthorized` keeps everything; any other reason with a null is a sign-out. */
export const accountReason = (reason: string | undefined): AccountReason | undefined =>
  reason === undefined || reason === 'unauthorized' ? reason : 'signed_out'

export function createAppAccount(followers: readonly AccountFollower[]): AppAccount {
  const cell = createPageAccount()
  return {
    async set(account, reason) {
      cell.set({ known: true, account })
      const answers = await Promise.all(
        followers.map((f) =>
          f.account(account, reason).catch((): IpcError => ({ code: 'invalid' })),
        ),
      )
      // An area this shell lacks answers `unsupported`; the binding still holds for the others.
      return answers.find((a) => a !== null && a.code !== 'unsupported') ?? null
    },
    dropPage() {
      cell.set({ known: false })
      for (const f of followers) {
        try {
          f.dropPage()
        } catch {
          // one area's failure never keeps another's attachments
        }
      }
    },
    pageAccount: readOnly(cell),
  }
}
