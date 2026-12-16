import { IMPLEMENTATION_ID } from './contracts/registry'

// How the conformance kits run. Recorded, the default: every registered implementation,
// offline, over its fixtures; that is what the merge gate runs. Live: one implementation against
// its real service, named by `GROVER_AGS_KIT_LIVE=<id>`, with that service's key in env; refused on
// the platforms `GROVER_AGS_KIT_LIVE_REFUSE` lists (comma-separated Node platform names; unset:
// `darwin`, so never on a person's Mac; empty: none).

export const KIT_LIVE_ENV = 'GROVER_AGS_KIT_LIVE'
export const KIT_LIVE_REFUSE_ENV = 'GROVER_AGS_KIT_LIVE_REFUSE'
const KIT_LIVE_REFUSED_BY_DEFAULT = 'darwin'

export type KitRun = { readonly mode: 'recorded' } | { readonly mode: 'live'; readonly id: string }

export class KitRunRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KitRunRefused'
  }
}

export function kitRun(
  env: Readonly<Record<string, string | undefined>>,
  platform: string,
): KitRun {
  const id = env[KIT_LIVE_ENV]?.trim()
  if (!id) return { mode: 'recorded' }
  if (!IMPLEMENTATION_ID.test(id))
    throw new KitRunRefused(`${KIT_LIVE_ENV}=${JSON.stringify(id)} is not an implementation id`)
  const refused = (env[KIT_LIVE_REFUSE_ENV] ?? KIT_LIVE_REFUSED_BY_DEFAULT)
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
  if (refused.includes(platform))
    throw new KitRunRefused(
      `${KIT_LIVE_ENV}: live kit runs are refused on ${platform} (${KIT_LIVE_REFUSE_ENV})`,
    )
  return { mode: 'live', id }
}

/** The implementations a kit spec runs: all of them recorded, or the one live one (unknown: none, said). */
export function kitTargets<T extends { readonly descriptor: { readonly id: string } }>(
  run: KitRun,
  all: readonly T[],
): readonly T[] {
  if (run.mode === 'recorded') return all
  const one = all.find((x) => x.descriptor.id === run.id)
  if (!one) throw new KitRunRefused(`${KIT_LIVE_ENV}=${run.id}: no such registered implementation`)
  return [one]
}
