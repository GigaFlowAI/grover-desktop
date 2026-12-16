// Types for scripts/dev-app.cjs, so a spec can import its pure parts.
import type { Flavour, FlavourName } from '../build/flavour.cjs'

export interface DevAppArgs {
  readonly flavour: FlavourName
  readonly origin: string | null
  readonly writeEnv: boolean
  readonly install: boolean
  readonly sign: string | null
  readonly help: boolean
}

export interface EnvLine {
  readonly key: string
  readonly value: string
  readonly ok: boolean
}

export const USAGE: string
export const DOWNLOAD_PLACEHOLDER: string
export const PLIST_REMOVED: readonly string[]
export const APP_ICON: string
export const ELECTRON_ICON: string
export function parseArgs(argv: readonly string[]): DevAppArgs
export function buildOf(args: Pick<DevAppArgs, 'flavour' | 'origin'>): {
  readonly flavour: Flavour
  readonly origin: string
}
export function appFolder(flavour: Flavour): string
export function appPackageJson(
  flavour: Flavour,
  version: string,
): {
  readonly name: string
  readonly productName: string
  readonly version: string
  readonly private: true
  readonly main: string
}
export function plistValues(
  flavour: Flavour,
  version: string,
): readonly (readonly [key: string, type: 'string' | 'json', value: string])[]
export function helperBundleId(electronId: string, bundleId: string): string
export function parseEnv(text: string): Record<string, string>
export function envPlan(text: string, origin: string, under?: Record<string, string>): EnvLine[]
export function applyEnv(text: string, plan: readonly EnvLine[]): string
export function nextSteps(a: {
  readonly flavour: Flavour
  readonly origin: string
  readonly app: string
  readonly signedWith: string
  readonly texts: boolean
  readonly env: readonly EnvLine[] | null
  readonly envWritten: boolean
  /** The identity's name when `signedWith` is its hash. */
  readonly signedName?: string | null | undefined
}): string
export function identityHash(listing: string, name: string): string | null
export function certHashOf(identity: string, listing: string): string | null
export function devPeerRequirement(bundleId: string, certHash: string): string
export const FUSE_SENTINEL: string
export const FUSE: Readonly<Record<string, number>>
export const DEV_FUSES: Readonly<Record<string, boolean>>
export function fuseBinary(app: string): string
export function setFuses(buf: Buffer, fuses: Readonly<Record<string, boolean>>): number
export function readFuses(buf: Buffer): Record<string, boolean | null>[]
export function assembleApp(a: {
  readonly flavour: Flavour
  readonly origin: string
  readonly version: string
  readonly electron: string
  readonly app: string
  readonly stage: string
}): Promise<void>
export function run(cmd: string, args: readonly string[], opts?: object): string
export function removeOwn(dir: string): void
/** the node-pty files the app carries, from an installed node-pty folder. */
export function nodePtyFiles(src: string): { from: string; rel: string }[]
