import { z } from 'zod'

// a presigned link the server hands the desktop over the device socket, so a Mac session's
// files travel as a box's do: the desktop downloads from the files bucket itself and the server never
// carries the bytes. One rule decides which links the desktop follows, so the server can check a link
// before it sends it and the desktop checks it again before it fetches:
//
//   - an https link to an S3 bucket's own host (`<bucket>.s3.<region>.amazonaws.com`, what the
//     production store presigns): no user, no port, nothing else; or
//   - the fake store's local link (`/api/v1/dev/files/<token>`, local runs only), a path on the
//     desktop's own Grover origin.
//
// Any other host (a redirect target, an address, the Grover origin's other paths) is refused.
// Any bucket host passes, not only Grover's own: the desktop does not know which bucket an
// environment uses, and the server that hands the link is the one that already drives the device.

/** the longest a link the server hands over lives (the store's upload cap, 15 minutes). */
export const FILE_LINK_SECONDS = 900

/** The longest link text taken (a presigned S3 GET is about 1,500 characters). */
export const FILE_LINK_MAX_CHARS = 4096

/** the most bytes one link carries (an archive part is at most 200 MB packed). */
export const FILE_LINK_MAX_BYTES = 200 * 1024 * 1024

/** The fake store's links on local runs: a path on the Grover origin (`DEV_FILES_PATH`). */
export const DEV_FILE_LINK_PATH = '/api/v1/dev/files/'

/** S3's own domain: a bucket's host is `<bucket>.s3.<region>.` and this. */
export const S3_DOMAIN = 'amazonaws.com'

/** An S3 bucket's virtual-hosted name: `<bucket>.s3.<region>.amazonaws.com` (or the global one). */
const S3_HOST = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]\.s3(?:\.[a-z0-9-]+)?\.amazonaws\.com$/

/** The fake store's token: its payload and signature, each base64url (`FakeFileStore.link`). */
const DEV_TOKEN = /^[A-Za-z0-9_-]{1,3900}\.[A-Za-z0-9_-]{1,128}$/

/**
 * the absolute URL the desktop fetches for `link`, or null when the link is not one it
 * follows. `origin` is the desktop's Grover origin (`https://app.example`, `http://localhost:3000`),
 * which only the fake store's local links resolve against.
 */
export function fileLinkTarget(link: string, origin: string): string | null {
  if (link.length === 0 || link.length > FILE_LINK_MAX_CHARS) return null
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0020\u007f\\]/.test(link)) return null
  if (link.startsWith(DEV_FILE_LINK_PATH)) {
    const token = link.slice(DEV_FILE_LINK_PATH.length)
    if (!DEV_TOKEN.test(token)) return null
    let base: URL
    try {
      base = new URL(origin)
    } catch {
      return null
    }
    if (base.protocol !== 'https:' && base.protocol !== 'http:') return null
    return `${base.origin}${DEV_FILE_LINK_PATH}${token}`
  }
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  if (!S3_HOST.test(url.hostname) || url.hash) return null
  return url.href
}

/** one file behind a link: the link and its exact length. */
export const fileLinkSchema = z.strictObject({
  link: z.string().min(1).max(FILE_LINK_MAX_CHARS),
  bytes: z.number().int().min(0).max(FILE_LINK_MAX_BYTES),
})
export type FileLink = z.infer<typeof fileLinkSchema>
