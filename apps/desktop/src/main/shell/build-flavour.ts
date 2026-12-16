import { buildOrigin, flavourNamed, type Flavour } from '../../../build/flavour.cjs'

// the flavour and origin this main process was
// built with. `scripts/bundle.cjs` defines both constants for a packaged build; a bundle without
// them (the e2e runs, `pnpm bundle`) is the release flavour. The release lock is checked here
// again, so a dev bundle pointed at the platform, or a release bundle at a local host, never
// starts.

declare const __GROVER_FLAVOUR__: string | undefined
declare const __GROVER_ORIGIN__: string | undefined

/** The flavour and origin from the build's constants (undefined when the bundle has none). */
export function resolveBuild(
  flavour: string | undefined,
  origin: string | undefined,
): {
  readonly flavour: Flavour
  readonly origin: string
} {
  const f = flavourNamed(flavour ?? 'release')
  return { flavour: f, origin: buildOrigin(f, origin ?? null) }
}

export const BUILD = resolveBuild(
  typeof __GROVER_FLAVOUR__ === 'string' ? __GROVER_FLAVOUR__ : undefined,
  typeof __GROVER_ORIGIN__ === 'string' ? __GROVER_ORIGIN__ : undefined,
)

/**
 * a dev build answers its own scheme (`grover-dev://`); the shell's parsers read
 * `grover://`, so the build's own scheme is read as that one. Any other link is left as it is.
 */
export function asGroverLink(raw: string, scheme: string): string {
  const own = `${scheme}://`
  return scheme !== 'grover' && raw.toLowerCase().startsWith(own)
    ? `grover://${raw.slice(own.length)}`
    : raw
}
