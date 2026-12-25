import { net } from 'electron'
import { identityHeaders } from '../user-agent'
import {
  RELEASES,
  WHATS_NEW,
  WHATS_NEW_BYTES_MAX,
  changesOf,
  notesAnswered,
  versionOfLatest,
} from './release-check.rules'

// the two questions the app asks about releases, of
// the public repository's own pages. Neither is GitHub's API, whose limit (60 an hour for a whole
// office's address) a check every few minutes would spend. No cookie or account goes with either.

const TIMEOUT_MS = 15_000

export interface ReleaseNet {
  /** The version marked Latest; null when offline, refused or not a version. */
  latest(): Promise<string | null>
  /** What that version changed; none when it doesn't say, null when the request failed. */
  changes(version: string): Promise<string[] | null>
}

export function electronReleaseNet(identity: string, releases: string = RELEASES): ReleaseNet {
  return {
    latest: () =>
      new Promise((resolve) => {
        // The redirect is the answer, so it is read and not followed.
        const request = net.request({
          method: 'HEAD',
          url: `${releases}/latest`,
          redirect: 'manual',
          credentials: 'omit',
        })
        const done = (location: string | null): void => {
          clearTimeout(timer)
          resolve(versionOfLatest(location, releases))
        }
        const timer = setTimeout(() => {
          done(null)
          request.abort()
        }, TIMEOUT_MS)
        for (const [k, v] of Object.entries(identityHeaders(identity))) request.setHeader(k, v)
        request.on('redirect', (_status, _method, location) => done(location))
        request.on('response', () => done(null))
        request.on('error', () => done(null))
        request.on('abort', () => done(null))
        request.end()
      }),

    async changes(version) {
      try {
        const res = await net.fetch(`${releases}/download/v${version}/${WHATS_NEW}`, {
          headers: identityHeaders(identity),
          credentials: 'omit',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        if (!notesAnswered(res.status)) return null
        if (res.status !== 200 || !res.body) return []
        const parts: Uint8Array[] = []
        let size = 0
        const reader = (res.body as ReadableStream<Uint8Array>).getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > WHATS_NEW_BYTES_MAX) {
            await reader.cancel()
            return []
          }
          parts.push(value)
        }
        return changesOf(Buffer.concat(parts).toString('utf8'), version)
      } catch {
        return null // offline, too slow or cut off
      }
    },
  }
}
