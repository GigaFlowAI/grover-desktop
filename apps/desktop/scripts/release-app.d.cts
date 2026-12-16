// Types for scripts/release-app.cjs, so a spec can import its pure parts.

export const USAGE: string
export const ZIP: string
export const ARCHS: readonly string[]
export const ONE_ARCH_ONLY: RegExp
export function parseArgs(argv: readonly string[]): { readonly out: string; readonly help: boolean }
export function electronAsset(
  version: string,
  arch: string,
): { readonly file: string; readonly url: string; readonly sums: string }
export function shaFor(sums: string, file: string): string | null
export function checksumLine(sha: string, file: string): string
export function isMachO(buf: Buffer): boolean
export function mergeUniversal(
  a: string,
  b: string,
  out: string,
  lipo: (a: string, b: string, dest: string) => void,
): { same: number; joined: string[]; oneArch: string[] }
export function fusesProblem(
  wires: readonly Record<string, boolean | null>[],
  wantWires: number,
): string | null
