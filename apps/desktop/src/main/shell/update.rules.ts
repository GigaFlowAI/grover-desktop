import { z } from 'zod'
import { identityHeaders } from '../user-agent'

// the kill switch. `<origin>/desktop/min-version.json` may say
// `{ "min": "1.2.0" }`; a shell below it shows "Update Grover" and stops answering tab tools. A file
// that is absent, unreadable or malformed changes nothing (it is absent today).

const semver = z.string().regex(/^\d+\.\d+\.\d+$/)
const minVersionSchema = z.object({ min: semver })

export function parseMinVersion(text: string): string | null {
  try {
    const p = minVersionSchema.safeParse(JSON.parse(text))
    return p.success ? p.data.min : null
  } catch {
    return null
  }
}

/** -1, 0 or 1; both strings are `x.y.z`. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d < 0 ? -1 : 1
  }
  return 0
}

export const updateRequired = (shell: string, min: string | null): boolean =>
  min !== null && semver.safeParse(shell).success && compareVersions(shell, min) < 0

export interface MinVersionResponse {
  readonly status: number
  text(): Promise<string>
}

/**
 * Fetches and decides; any failure at all is "not required". The request names the desktop
 * the API's edge refuses one with no `user-agent`.
 */
export async function checkUpdateRequired(
  shell: string,
  origin: string,
  identity: string,
  get: (url: string, headers: Record<string, string>) => Promise<MinVersionResponse>,
): Promise<boolean> {
  try {
    const res = await get(`${origin}/desktop/min-version.json`, identityHeaders(identity))
    if (res.status !== 200) return false
    return updateRequired(shell, parseMinVersion(await res.text()))
  } catch {
    return false
  }
}

let required = false
/** the device channel asks this before answering a tab tool (`update_required`). */
export const isUpdateRequired = (): boolean => required
export const setUpdateRequired = (v: boolean): void => {
  required = v
}
