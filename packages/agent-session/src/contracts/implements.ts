import { z } from 'zod'

// The four pluggable interfaces of agent sessions are versioned contracts. Every implementation
// declares which one it implements, as `{contract, major, minor}`; a registry refuses a major this
// build does not read. A minor only adds optional fields or capabilities (absent reads as the
// weakest value, which has a fallback); anything breaking is a new major, registered beside the old
// one with its own schema and kit.

/** The versioned contracts. `PtySource` is not one: it is internal to `@grover/session-host`. */
export const CONTRACT_NAMES = [
  'agent-adapter',
  'session-host',
  'sandbox-provider',
  'workspace-store',
] as const

export type ContractName = (typeof CONTRACT_NAMES)[number]

/** A contract's majors this build reads, each with its newest minor: `{1: 0}` is @1.0 only. */
export type MajorVersions = Readonly<Record<number, number>>

/** Each contract's majors this build reads. Two majors side by side: `{1: 4, 2: 0}`. */
export const CONTRACTS: Readonly<Record<ContractName, { readonly majors: MajorVersions }>> = {
  'agent-adapter': { majors: { 1: 0 } },
  'session-host': { majors: { 1: 0 } },
  'sandbox-provider': { majors: { 1: 0 } },
  'workspace-store': { majors: { 1: 0 } },
}

/** The majors in a versions table, ascending. */
export const majorsOf = (versions: MajorVersions): number[] =>
  Object.keys(versions)
    .map(Number)
    .sort((a, b) => a - b)

/** What an implementation declares: the contract, its major and the minor it was written against. */
export interface Implements<C extends ContractName = ContractName> {
  readonly contract: C
  readonly major: number
  readonly minor: number
}

export const implementsSchema = z
  .object({
    contract: z.enum(CONTRACT_NAMES),
    major: z.number().int().min(1),
    minor: z.number().int().min(0),
  })
  .strict()

/** Why a declaration is refused. */
export class ContractRefused extends Error {
  constructor(
    readonly code: 'wrong-contract' | 'unknown-major' | 'newer-minor' | 'malformed',
    message: string,
  ) {
    super(message)
    this.name = 'ContractRefused'
  }
}

/**
 * Checks a declaration against the contract it is registered for: the contract's name, a major this
 * build reads, and a minor no newer than this build's newest of that major. A newer minor is refused
 * because a minor can add a capability whose weakest value this build doesn't know, so it could not
 * fall back from it; a contract's minor lands before anything declares it. An older minor is
 * accepted: whatever it lacks reads as its weakest value.
 */
export function checkImplements<C extends ContractName>(
  expected: C,
  declared: unknown,
  versions: MajorVersions = CONTRACTS[expected].majors,
): Implements<C> {
  const parsed = implementsSchema.safeParse(declared)
  if (!parsed.success)
    throw new ContractRefused('malformed', `implements is not {contract, major, minor}`)
  const d = parsed.data
  if (d.contract !== expected)
    throw new ContractRefused('wrong-contract', `implements ${d.contract}, not ${expected}`)
  const newest = versions[d.major]
  if (newest === undefined)
    throw new ContractRefused(
      'unknown-major',
      `${expected}@${d.major} is not a major this build reads (${majorsOf(versions)
        .map((m) => `@${m}`)
        .join(', ')})`,
    )
  if (d.minor > newest)
    throw new ContractRefused(
      'newer-minor',
      `${expected}@${d.major}.${d.minor} is newer than this build's ${expected}@${d.major}.${newest}`,
    )
  return { contract: expected, major: d.major, minor: d.minor }
}

/** An implementation was asked for what its capabilities say it can't do. */
export class Unsupported extends Error {
  constructor(
    readonly contract: ContractName,
    readonly id: string,
    readonly what: string,
  ) {
    super(`${contract} ${id} can't ${what}`)
    this.name = 'Unsupported'
  }
}
