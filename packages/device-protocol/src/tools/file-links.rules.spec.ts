import { FILE_LINK_MAX_BYTES, S3_DOMAIN, fileLinkSchema, fileLinkTarget } from './file-links'

// which presigned links the desktop follows.
// The server checks a link with this rule before it hands it over; the desktop checks it again
// before it fetches.

const ORIGIN = 'https://app.grover.example'
const S3 = `https://grover-prod-files-123456789012.s3.us-east-1.${S3_DOMAIN}/t_1/threads/th_1/f.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc`

describe('the files bucket host only', () => {
  it('an https link to an S3 bucket host is followed as it is', () => {
    expect(fileLinkTarget(S3, ORIGIN)).toBe(S3)
    const global = `https://my-bucket.s3.${S3_DOMAIN}/k?X-Amz-Signature=1`
    expect(fileLinkTarget(global, ORIGIN)).toBe(global)
  })

  it('the fake store’s local link resolves on the desktop’s own Grover origin', () => {
    const token = 'eyJtIjoiZ2V0In0.c2lnbmF0dXJl'
    expect(fileLinkTarget(`/api/v1/dev/files/${token}`, 'http://localhost:3000')).toBe(
      `http://localhost:3000/api/v1/dev/files/${token}`,
    )
    expect(fileLinkTarget(`/api/v1/dev/files/${token}`, `${ORIGIN}/some/path`)).toBe(
      `${ORIGIN}/api/v1/dev/files/${token}`,
    )
  })

  it.each([
    ['plain http to the bucket', S3.replace('https:', 'http:')],
    ['another host', 'https://evil.example/t_1/f.png'],
    ['a host that only ends like S3', `https://evil.example/x.s3.${S3_DOMAIN}/f`],
    ['S3 as a subdomain of another host', `https://b.s3.us-east-1.${S3_DOMAIN}.evil.example/f`],
    ['a user in the link', `https://u:p@b.s3.us-east-1.${S3_DOMAIN}/f`],
    ['a port', `https://b.s3.us-east-1.${S3_DOMAIN}:8443/f`],
    ['an address', 'https://169.254.169.254/latest/meta-data'],
    ['path-style S3', `https://s3.us-east-1.${S3_DOMAIN}/bucket/f`],
    ['another Grover path', '/api/v1/auth/me'],
    ['a dev link with a path in its token', '/api/v1/dev/files/../../auth/me'],
    ['a dev link with no signature', '/api/v1/dev/files/abc'],
    ['a protocol-relative link', `//b.s3.us-east-1.${S3_DOMAIN}/f`],
    ['a space', `https://b.s3.us-east-1.${S3_DOMAIN}/a b`],
    ['a backslash', `https://b.s3.us-east-1.${S3_DOMAIN}\\@evil.example/`],
    ['a fragment', `${S3}#x`],
    ['nothing', ''],
    ['too long', `${S3}&p=${'a'.repeat(5000)}`],
    ['file', 'file:///etc/passwd'],
  ])('refused: %s', (_why, link) => {
    expect(fileLinkTarget(link, ORIGIN)).toBeNull()
  })

  it('a dev link is refused on an origin that is not http(s)', () => {
    expect(fileLinkTarget('/api/v1/dev/files/a.b', 'file:///Applications')).toBeNull()
    expect(fileLinkTarget('/api/v1/dev/files/a.b', 'not a url')).toBeNull()
  })

  it('a link carries its exact length, at most an archive part', () => {
    expect(fileLinkSchema.safeParse({ link: S3, bytes: 12 }).success).toBe(true)
    expect(fileLinkSchema.safeParse({ link: S3, bytes: FILE_LINK_MAX_BYTES + 1 }).success).toBe(
      false,
    )
    expect(fileLinkSchema.safeParse({ link: S3, bytes: -1 }).success).toBe(false)
    expect(fileLinkSchema.safeParse({ link: S3, bytes: 1, extra: 1 }).success).toBe(false)
  })
})
