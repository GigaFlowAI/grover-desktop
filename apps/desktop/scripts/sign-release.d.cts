// Types for scripts/sign-release.cjs, so a spec can import its pure parts.

export interface SignStep {
  readonly rel: string
  readonly entitlements: string | null
}
export interface CodeEntry {
  readonly rel: string
  readonly kind: 'macho' | 'bundle'
}
export interface Notary {
  readonly key: string
  readonly keyId: string
  readonly issuer: string
}
export interface SigningConfig {
  readonly identity: string | null
  readonly team: string
  readonly keychain: string | null
  /** the update feed sealed into the app, or null. */
  readonly feed: string | null
  readonly notary: Notary | null
}

export const USAGE: string
export const PART_DIR: string
export const ENTITLEMENTS: {
  readonly node: string
  readonly launcher: string
  readonly browser: string
  readonly helpers: string
}
export function parseArgs(argv: readonly string[]): {
  readonly zip: string
  readonly out: string
  readonly notarize: boolean
  readonly help: boolean
}
export function signingConfig(
  env: Readonly<Record<string, string | undefined>>,
  notarize: boolean,
): Partial<SigningConfig> & { readonly problem?: string }
export function developerIdHash(listing: string, team: string): string | null
export function codeIn(app: string): CodeEntry[]
export function entitlementsFor(rel: string): string | null
export function signPlan(entries: readonly CodeEntry[]): SignStep[]
export function codesignArgs(
  step: SignStep,
  app: string,
  cfg: { readonly identity: string | null; readonly keychain: string | null },
): string[]
export function teamRequirement(identifier: string, team: string): string
export function developerIdRequirement(identifier: string, team: string): string
export function teamIn(display: string): string | null
export function notaryArgs(zip: string, notary: Notary): string[]
export function notaryOutcome(stdout: string): {
  readonly id: string | null
  readonly accepted: boolean
  readonly status: string
}
export function gatekeeperNotarized(out: string): boolean
export const DMG: string
export const UPDATE_JSON: string
export const APP_INSTALLER: string
export function pinInstaller(text: string, team: string): string
export function gatekeeperOff(out: string): boolean
export function checkVerdict(verdict: string, what: string, log?: (line: string) => void): void
export function updateJson(feed: string, team: string): string
export function dmgCreateArgs(folder: string, dmg: string): string[]
export function dmgSignArgs(
  dmg: string,
  cfg: { readonly identity: string | null; readonly keychain: string | null },
): string[]
export function gatekeeperDmgArgs(dmg: string): string[]
