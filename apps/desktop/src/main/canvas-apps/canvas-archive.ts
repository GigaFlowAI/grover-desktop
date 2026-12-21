import { randomBytes } from 'node:crypto'
import { open, rename, rm } from 'node:fs/promises'
import { fileLinkTarget, type FileLink } from '@grover/device-protocol'
import type { Log } from '../compose'

// the desktop's one call to the files bucket. A Mac session's files
// travel as a box's do: the server presigns a link and hands it over the device socket, and the
// desktop fetches it itself, so the server never carries the bytes. This file is the only one that
// makes that call (`web-parity.md`'s allow-list), and every call is:
//
//   checked    the link passes `fileLinkTarget` (an https S3 bucket host, or the fake store's local
//              path on the desktop's own Grover origin) before anything is fetched; a redirect is
//              never followed (it fails the download).
//   exact      the body is exactly the link's `bytes`: a `content-length` that disagrees, a body
//              that runs past it (stopped there) or ends short fails it.
//   timed      each download answers within its deadline, `timeout` past it.
//   written    into a fresh file beside `dest` (created exclusively, 0600, never through a link),
//              renamed over `dest` only once whole; a failed download leaves nothing behind.
//
// Where `dest` may be (the session's own folder) is the caller's rule. Downloads only for now: the
// uploads come with the Mac session's archive. Nothing here logs a link, a path or a byte.

/** The response a link's fetch answers with: Node's `fetch` as the device module hands it over. */
export interface LinkResponse {
  readonly status: number
  readonly headers: { get(name: string): string | null }
  readonly body: AsyncIterable<Uint8Array> | null
}

/**
 * A GET of one checked link: never follows a redirect, stops when `signal` aborts, and asks for the
 * stored bytes as they are (`accept-encoding: identity`, so a length is the stored length).
 */
export type LinkFetch = (
  url: string,
  init: {
    readonly method: 'GET'
    readonly redirect: 'error'
    readonly signal: AbortSignal
    readonly headers: { readonly 'accept-encoding': 'identity' }
  },
) => Promise<LinkResponse>

/** Why a download failed, named for the caller and the log (never a link or a path). */
export type DownloadFailure =
  /** The link is not one the desktop follows (`fileLinkTarget`). */
  | 'refused'
  /** No answer: the network, a redirect, the bucket refused the connection. */
  | 'unreachable'
  /** An answer other than 200 (an expired or altered link: 403). */
  | 'status'
  /** The body was not exactly the link's `bytes`. */
  | 'length'
  | 'timeout'
  /** The file could not be written beside `dest`. */
  | 'write'

export type Downloaded =
  { readonly ok: true } | { readonly ok: false; readonly why: DownloadFailure }

export interface FileLinks {
  /**
   * the link's file written at `dest` (absolute); never throws. `deadlineMs`: the most it
   * takes (default `downloadDeadline(bytes)`; a caller with less time left passes less).
   */
  download(link: FileLink, dest: string, o?: { readonly deadlineMs?: number }): Promise<Downloaded>
}

export interface FileLinksDeps {
  readonly fetch: LinkFetch
  /** The desktop's Grover origin: only the fake store's local links resolve against it. */
  readonly origin: string
  readonly log?: Log
}

/**
 * The most one download takes by default: 30 s, plus a second per MiB (at least 1 MiB/s), so a
 * 200 MB archive part has its time and a stalled small file stops soon.
 */
export function downloadDeadline(bytes: number): number {
  return 30_000 + Math.ceil(bytes / (1024 * 1024)) * 1_000
}

class Failed extends Error {
  constructor(readonly why: DownloadFailure) {
    super(why)
  }
}

export function createFileLinks(deps: FileLinksDeps): FileLinks {
  async function fetchTo(
    url: string,
    bytes: number,
    temp: string,
    signal: AbortSignal,
    created: () => void,
  ) {
    const res = await deps
      .fetch(url, {
        method: 'GET',
        redirect: 'error',
        signal,
        headers: { 'accept-encoding': 'identity' },
      })
      .catch((): never => {
        throw new Failed(signal.aborted ? 'timeout' : 'unreachable')
      })
    if (res.status !== 200) throw new Failed('status')
    const length = res.headers.get('content-length')
    if (length !== null && Number(length) !== bytes) throw new Failed('length')
    // `wx`: a fresh file only; a name already there (a link planted beside `dest`) refuses.
    const fh = await open(temp, 'wx', 0o600).catch((): never => {
      throw new Failed('write')
    })
    created()
    try {
      let got = 0
      try {
        for await (const chunk of res.body ?? []) {
          if (got + chunk.byteLength > bytes) throw new Failed('length')
          // A write may take less than it was given: the rest is written until none is left.
          for (let at = 0; at < chunk.byteLength;) {
            const { bytesWritten } = await fh
              .write(chunk, at, chunk.byteLength - at, got + at)
              .catch((): never => {
                throw new Failed('write')
              })
            if (bytesWritten <= 0) throw new Failed('write')
            at += bytesWritten
          }
          got += chunk.byteLength
        }
      } catch (e) {
        if (e instanceof Failed) throw e
        throw new Failed(signal.aborted ? 'timeout' : 'unreachable')
      }
      if (got !== bytes) throw new Failed('length')
    } finally {
      await fh.close().catch(() => undefined)
    }
  }

  return {
    async download(link, dest, o = {}) {
      const url = fileLinkTarget(link.link, deps.origin)
      if (!url) {
        deps.log?.('file_link_refused')
        return { ok: false, why: 'refused' }
      }
      const temp = `${dest}.part-${randomBytes(6).toString('hex')}`
      const stop = new AbortController()
      const timer = setTimeout(() => stop.abort(), o.deadlineMs ?? downloadDeadline(link.bytes))
      // Only a file this download made is ever removed (never one already at that name).
      let made = false
      try {
        await fetchTo(url, link.bytes, temp, stop.signal, () => {
          made = true
        })
        if (stop.signal.aborted) throw new Failed('timeout')
        await rename(temp, dest).catch((): never => {
          throw new Failed('write')
        })
        return { ok: true }
      } catch (e) {
        const why = e instanceof Failed ? e.why : 'write'
        deps.log?.('file_link_failed', { why })
        if (made) await rm(temp, { force: true }).catch(() => undefined)
        return { ok: false, why }
      } finally {
        clearTimeout(timer)
        // The body is never read past a failure: its connection goes.
        stop.abort()
      }
    },
  }
}
