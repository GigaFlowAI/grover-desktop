// Types for scripts/update-feed.cjs, so a spec can import its pure parts.

export interface UpdateFeed {
  readonly currentRelease: string
  readonly releases: readonly {
    readonly version: string
    readonly updateTo: {
      readonly version: string
      readonly name: string
      readonly notes: string
      readonly pub_date: string
      readonly url: string
    }
  }[]
}

export const FILES: {
  readonly zip: string
  readonly dmg: string
  readonly feed: string
  readonly installer: string
}
export const USAGE: string
export function latestUrl(repo: string, file: string): string
export function releaseUrl(repo: string, tag: string, file: string): string
export function feedUrl(repo: string): string
export function feedFor(input: { tag: string; repo: string; date: Date }): UpdateFeed
export function parseArgs(argv: readonly string[]): {
  readonly tag: string
  readonly repo: string
  readonly out: string
  readonly help: boolean
}
