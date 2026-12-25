export interface WhatsNew {
  readonly version: string
  readonly changes: readonly string[]
}
export const FILE: string
export const SOURCE: string
export const MAX: number
export const CHARS: number
export function problemWith(changes: unknown): string | null
export function whatsNewFor(notes: Readonly<Record<string, unknown>>, tag: string): WhatsNew | null
export function parseArgs(argv: readonly string[]): { tag: string; out: string }
