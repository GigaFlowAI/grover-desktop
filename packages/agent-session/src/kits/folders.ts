import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { FAKE_AGENT } from '../fakes/fake-agent'
import { FAKE_STORE } from '../fakes/fake-store'

/** Where each fake lives, by registry: the only folder that may name its id. */
const FAKE_HOMES: Readonly<Record<'adapters' | 'stores', Readonly<Record<string, string>>>> = {
  adapters: { [FAKE_AGENT.descriptor.id]: 'src/fakes/fake-agent' },
  stores: { [FAKE_STORE.descriptor.id]: 'src/fakes/fake-store' },
}

/** This package's folder. */
export const PACKAGE_ROOT = join(__dirname, '..', '..')

/** An implementation's own folder: `src/<kind>/<id>/`, or a fake's home. */
export function implementationFolder(kind: keyof typeof FAKE_HOMES, id: string): string {
  const own = join(PACKAGE_ROOT, 'src', kind, id)
  if (existsSync(own)) return own
  const fake = FAKE_HOMES[kind][id]
  if (fake) return join(PACKAGE_ROOT, fake)
  throw new Error(`no folder for ${kind} ${id}: expected src/${kind}/${id}/`)
}
