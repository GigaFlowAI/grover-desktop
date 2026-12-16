import {
  checkImplements,
  CONTRACTS,
  majorsOf,
  type ContractName,
  type Implements,
  type MajorVersions,
} from './implements'

// One registry per pluggable contract with implementations (adapters, sandbox providers, workspace
// stores), keyed by id. Session hosts have none: they are a closed pair (`local`, `sandbox`), and a
// new backend arrives as a sandbox provider. Core code looks an implementation up by an id it was
// handed (a stored row, a person's pick) and then reads its capabilities: it never names one.

/** What an implementation's id looks like: also its folder's name. */
export const IMPLEMENTATION_ID = /^[a-z][a-z0-9-]{0,30}$/

/** Anything a registry holds: a descriptor with its id and what it implements. */
export interface Registered<C extends ContractName> {
  readonly descriptor: { readonly id: string; readonly implements: Implements<C> }
}

export type RegistryErrorCode = 'bad-id' | 'duplicate' | 'unknown-id' | 'malformed' | 'ineligible'

export class RegistryError extends Error {
  constructor(
    readonly code: RegistryErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'RegistryError'
  }
}

export interface Registry<T> {
  readonly contract: ContractName
  /** The ids, in registration order. */
  ids(): readonly string[]
  get(id: string): T | undefined
  /** The implementation, or `unknown-id` naming the registered ids. */
  require(id: string): T
  all(): readonly T[]
}

/** How a registry checks its entries. */
export interface RegistryOptions {
  /** One schema check per major the registry reads (throws on a descriptor it refuses). */
  readonly validate: Readonly<Record<number, (descriptor: unknown) => void>>
  /** The majors read and each one's newest minor; the contract's own by default. */
  readonly versions?: MajorVersions
  /** Why an entry can't serve at all (null: it can), checked after its schema. */
  readonly ineligible?: (descriptor: unknown) => string | null
}

/**
 * A registry over a list (the production lists are `adapters/index.ts`, `stores/index.ts` and
 * session-host's `providers/index.ts`; tests add their fakes to a list of their own). Each entry is
 * checked on the way in: its id, its `implements` (wrong contract, unknown major or newer minor
 * refused), no duplicate, its descriptor against its own major's schema, and, where the contract
 * has one, that it can serve at all. Two majors register side by side, each read by its schema.
 */
export function makeRegistry<C extends ContractName, T extends Registered<C>>(
  contract: C,
  list: readonly T[],
  o: RegistryOptions,
): Registry<T> {
  const versions = o.versions ?? CONTRACTS[contract].majors
  for (const major of majorsOf(versions))
    if (!o.validate[major]) throw new Error(`${contract}@${major} has no schema in this registry`)
  const byId = new Map<string, T>()
  for (const entry of list) {
    const { id } = entry.descriptor
    if (typeof id !== 'string' || !IMPLEMENTATION_ID.test(id))
      throw new RegistryError(
        'bad-id',
        `${contract} id ${JSON.stringify(id)} must match ${IMPLEMENTATION_ID.source}`,
      )
    const { major } = checkImplements(contract, entry.descriptor.implements, versions)
    if (byId.has(id)) throw new RegistryError('duplicate', `${contract} ${id} is registered twice`)
    try {
      o.validate[major]?.(entry.descriptor)
    } catch (error) {
      throw new RegistryError(
        'malformed',
        `${contract} ${id}: its descriptor does not match ${contract}@${major}: ${(error as Error).message}`,
      )
    }
    const why = o.ineligible?.(entry.descriptor) ?? null
    if (why) throw new RegistryError('ineligible', `${contract} ${id} can't serve: ${why}`)
    byId.set(id, entry)
  }
  const ids = () => [...byId.keys()]
  return {
    contract,
    ids,
    get: (id) => byId.get(id),
    require: (id) => {
      const found = byId.get(id)
      if (!found)
        throw new RegistryError(
          'unknown-id',
          `no ${contract} ${JSON.stringify(id)}; registered: ${ids().join(', ') || 'none'}`,
        )
      return found
    },
    all: () => [...byId.values()],
  }
}
