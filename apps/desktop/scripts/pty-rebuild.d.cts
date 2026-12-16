// Types for scripts/pty-rebuild.cjs, so build/packaging.rules.spec.ts can import its pure parts.
export const ARCHS: readonly ['arm64', 'x64']
export const ELECTRON_HEADERS: string
export const USAGE: string
export function parseArgs(argv: readonly string[], hostArch?: string): { arch: string }
export function rebuildArgs(electronVersion: string, arch: string): string[]
export function nodeGyp(env?: Readonly<Record<string, string | undefined>>, execPath?: string): string
