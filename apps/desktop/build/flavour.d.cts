// Types for build/flavour.cjs, so the main process and the specs can import it.
export type FlavourName = 'release' | 'dev'

export interface Flavour {
  readonly name: FlavourName
  readonly productName: string
  readonly bundleId: string
  readonly messagesBundleId: string
  readonly scheme: string
  readonly origin: string
  readonly supportFolder: string
  readonly keychainServices: readonly string[]
  readonly signingIdentity: string | null
  /** The icon file under build/ for the app and its texts part (scripts/brand/sync.cjs). */
  readonly icon: string
}

export const PLATFORM_ORIGIN: string
export const DEV_ORIGIN: string
export const FLAVOURS: Readonly<Record<FlavourName, Flavour>>
export function flavourNamed(name: string): Flavour
export function originAllowed(flavour: Flavour, url: string): boolean
export function buildOrigin(flavour: Flavour, wanted?: string | null): string
export function isLocalHost(hostname: string): boolean
