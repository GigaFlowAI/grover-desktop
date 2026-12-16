// Types for scripts/bundle.cjs, so a spec can import `entries` and `defines`.
export interface BuildConstants {
  readonly flavour: string
  readonly origin: string
}
export function entries(
  argv: readonly string[],
  exists?: (path: string) => boolean,
): Record<string, string>
export function defines(build?: BuildConstants): Record<string, string>
export function bundle(
  argv: readonly string[],
  opts?: { readonly outdir?: string; readonly build?: BuildConstants },
): Promise<void>
/** The entries bundled by default (name → source). */
export const DEFAULT_ENTRIES: Readonly<Record<string, string>>
/** What is never bundled (node-pty stays a native module on disk). */
export const EXTERNAL: readonly string[]
