import { egressAllowed } from '@grover/device-protocol'
import {
  EGRESS_PROXY_USER,
  nat64FromAnswers,
  upstreamRequestHeaders,
  type CheckEnv,
  absoluteTarget,
  bucketTake,
  checkTarget,
  connectTarget,
  egressProxyEnv,
  forwardHeaders,
  fullBucket,
  hostPrefixes,
  proxyAuthorized,
  underConnectionCap,
  verdictStatus,
} from './egress-proxy.rules'

// the desktop proxy's pure part. The allow-list itself is @grover/device-protocol's
// `egressVerdict` (egress.rules.spec.ts there); here, how the proxy reads requests around it.

const basic = (user: string, pass: string) =>
  `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`

describe('the env the app gets', () => {
  it('HTTP_PROXY and HTTPS_PROXY carry the secret; NODE_USE_ENV_PROXY=1; no NO_PROXY', () => {
    const env = egressProxyEnv(47123, 'abc123')
    const url = 'http://grover:abc123@127.0.0.1:47123'
    expect(env).toEqual({
      HTTP_PROXY: url,
      HTTPS_PROXY: url,
      http_proxy: url,
      https_proxy: url,
      NO_PROXY: '',
      no_proxy: '',
      NODE_USE_ENV_PROXY: '1',
    })
    const parsed = new URL(env['HTTPS_PROXY'] as string)
    expect([parsed.hostname, parsed.port, parsed.username, parsed.password]).toEqual([
      '127.0.0.1',
      '47123',
      EGRESS_PROXY_USER,
      'abc123',
    ])
  })
})

describe("Proxy-Authorization carries the session's secret", () => {
  it.each([
    [basic('grover', 's3cret'), true],
    [basic('anyone', 's3cret'), true],
    [`basic ${Buffer.from('grover:s3cret').toString('base64')}`, true],
    [basic('grover', 's3cre'), false],
    [basic('grover', 's3cret!'), false],
    [basic('grover', ''), false],
    [basic('s3cret', ''), false],
    ['Bearer s3cret', false],
    ['Basic', false],
    ['Basic !!!', false],
    [undefined, false],
  ])('%j → %s', (header, ok) => {
    expect(proxyAuthorized(header, 's3cret')).toBe(ok)
  })

  it('an empty secret authorizes nothing', () => {
    expect(proxyAuthorized(basic('grover', ''), '')).toBe(false)
  })
})

describe('step 5, CONNECT targets: ports 80 and 443 only, the name rule first', () => {
  it.each([
    ['example.com:443', { host: 'example.com', port: 443 }],
    ['Example.COM:80', { host: 'example.com', port: 80 }],
    ['93.184.216.34:443', { host: '93.184.216.34', port: 443 }],
    ['[2606:2800:220:1::1]:443', { host: '[2606:2800:220:1::1]', port: 443 }],
  ])('%s is read', (raw, want) => {
    expect(connectTarget(raw)).toMatchObject({ ok: true, target: want })
  })

  it.each([
    ['example.com:22', 403, 'port'],
    ['example.com:8443', 403, 'port'],
    ['example.com:0443', 400, 'bad-request'],
    ['example.com:', 400, 'bad-request'],
    ['example.com', 400, 'bad-request'],
    ['example.com:443:443', 400, 'bad-request'],
    ['2606:2800:220:1::1:443', 400, 'bad-request'],
    ['[::1:443', 400, 'bad-request'],
    ['[::1]x:443', 400, 'bad-request'],
    ['user@example.com:443', 400, 'bad-request'],
    ['example.com/x:443', 400, 'bad-request'],
    ['exa mple.com:443', 400, 'bad-request'],
    ['example.com%00:443', 400, 'bad-request'],
    [':443', 400, 'bad-request'],
    ['', 400, 'bad-request'],
    ['nas.local:443', 403, 'bad-name'],
    ['localhost:443', 403, 'bad-name'],
    ['printer:80', 403, 'bad-name'],
    ['127.1:443', 403, 'bad-name'],
    ['2130706433:443', 403, 'bad-name'],
    ['metadata.google.internal:80', 403, 'bad-name'],
  ])('%j is refused %d %s', (raw, status, reason) => {
    expect(connectTarget(raw)).toEqual({ ok: false, status, reason })
  })
})

describe('steps 5, 7, absolute-form targets', () => {
  it.each([
    [
      'http://example.com/a?b=1',
      'example.com',
      { host: 'example.com', port: 80, path: '/a?b=1', hostHeader: 'example.com' },
    ],
    [
      'http://example.com',
      undefined,
      { host: 'example.com', port: 80, path: '/', hostHeader: 'example.com' },
    ],
    [
      'http://example.com?q',
      'example.com',
      { host: 'example.com', port: 80, path: '/?q', hostHeader: 'example.com' },
    ],
    [
      'HTTP://Example.com:80/x',
      'example.COM:80',
      { host: 'example.com', port: 80, path: '/x', hostHeader: 'example.com' },
    ],
    [
      'http://example.com:443/x',
      'example.com:443',
      { host: 'example.com', port: 443, path: '/x', hostHeader: 'example.com:443' },
    ],
    [
      'http://example.com./x',
      'example.com',
      { host: 'example.com', port: 80, path: '/x', hostHeader: 'example.com' },
    ],
    [
      'http://8.8.8.8/x',
      '8.8.8.8',
      { host: '8.8.8.8', port: 80, path: '/x', hostHeader: '8.8.8.8' },
    ],
    [
      'http://[2001:4860:4860::8888]/',
      '[2001:4860:4860::8888]',
      { host: '[2001:4860:4860::8888]', port: 80, path: '/', hostHeader: '[2001:4860:4860::8888]' },
    ],
  ])('%s (Host %j) is read', (url, host, want) => {
    expect(absoluteTarget(url, host)).toEqual({ ok: true, target: want })
  })

  it.each([
    ['/path', 'example.com', 400, 'origin-form'],
    ['*', undefined, 400, 'origin-form'],
    ['https://example.com/', 'example.com', 403, 'scheme'],
    ['ftp://example.com/', 'example.com', 403, 'scheme'],
    ['file:///etc/passwd', undefined, 403, 'scheme'],
    ['http://user:pw@example.com/', 'example.com', 400, 'userinfo'],
    ['http://evil.com@127.0.0.1/', '127.0.0.1', 400, 'userinfo'],
    ['http://example.com:8080/', 'example.com:8080', 403, 'port'],
    ['http://example.com:22/', 'example.com:22', 403, 'port'],
    ['http://example.com:080/', 'example.com:080', 400, 'bad-request'],
    ['http://localhost/', 'localhost', 403, 'bad-name'],
    ['http://nas.local/', 'nas.local', 403, 'bad-name'],
    ['http://0x7f.1/', '0x7f.1', 403, 'bad-name'],
    ['http://2130706433/', '2130706433', 403, 'bad-name'],
    ['http://example.com/', 'other.example.com', 403, 'host-mismatch'],
    ['http://example.com/', 'example.com:443', 403, 'host-mismatch'],
    ['http://example.com:443/', 'example.com', 403, 'host-mismatch'],
    ['http://example.com/', '169.254.169.254', 403, 'host-mismatch'],
    ['http://example.com/', 'localhost', 403, 'host-mismatch'],
    ['http://example.com/', '', 403, 'host-mismatch'],
    ['http://example.com/a b', 'example.com', 400, 'bad-request'],
    ['http://example.com\\@127.0.0.1/', 'example.com', 400, 'userinfo'],
    ['http:///x', undefined, 400, 'bad-request'],
  ])('%j (Host %j) is refused %d %s', (url, host, status, reason) => {
    expect(absoluteTarget(url, host)).toEqual({ ok: false, status, reason })
  })
})

const env = (
  resolve: CheckEnv['resolve'],
  hostAddresses: CheckEnv['hostAddresses'] = () => [],
  nat64: readonly string[] = [],
): CheckEnv => ({ resolve, hostAddresses, nat64Prefixes: () => Promise.resolve(nat64) })

describe('steps 1–4, each connection is checked again, the name resolved now', () => {
  const PUBLIC = '93.184.216.34'

  it('a name resolves at each check (rebinding: public first, loopback next)', async () => {
    const answers = [[PUBLIC], ['127.0.0.1']]
    const resolve = jest.fn(() => Promise.resolve(answers.shift() ?? []))
    expect(await checkTarget('example.com', 443, env(resolve))).toEqual({
      ok: true,
      address: PUBLIC,
    })
    expect(await checkTarget('example.com', 443, env(resolve))).toEqual({
      ok: false,
      reason: 'not-public',
      address: '127.0.0.1',
    })
    expect(resolve).toHaveBeenCalledTimes(2)
  })

  it('an IP literal is never resolved; a refused name or port is refused before any lookup', async () => {
    const resolve = jest.fn(() => Promise.resolve([PUBLIC]))
    expect(await checkTarget('[::1]', 443, env(resolve))).toMatchObject({
      ok: false,
      reason: 'not-public',
    })
    expect(await checkTarget('169.254.169.254', 80, env(resolve))).toMatchObject({ ok: false })
    expect(await checkTarget('nas.local', 443, env(resolve))).toEqual({
      ok: false,
      reason: 'bad-name',
      address: null,
    })
    expect(await checkTarget('example.com', 22, env(resolve))).toEqual({
      ok: false,
      reason: 'port',
      address: null,
    })
    expect(resolve).not.toHaveBeenCalled()
  })

  it("step 2, an address in the network's NAT64 prefix is checked as its IPv4", async () => {
    const resolve = () => Promise.resolve(['2001:67c:2b0:db32::a00:5'])
    const nsp = ['2001:67c:2b0:db32::/96']
    expect((await checkTarget('example.com', 443, env(resolve))).ok).toBe(true)
    expect(
      await checkTarget(
        'example.com',
        443,
        env(resolve, () => [], nsp),
      ),
    ).toMatchObject({
      ok: false,
      reason: 'embedded-not-public',
    })
    expect(
      await checkTarget(
        '[2001:67c:2b0:db32::a9fe:a9fe]',
        80,
        env(resolve, () => [], nsp),
      ),
    ).toMatchObject({ ok: false })
    // A failed discovery is no prefix, not a failed check.
    const failing: CheckEnv = {
      ...env(resolve),
      nat64Prefixes: () => Promise.reject(new Error('x')),
    }
    expect((await checkTarget('example.com', 443, failing)).ok).toBe(true)
  })

  it('a lookup that fails is no address', async () => {
    const resolve = jest.fn(() => Promise.reject(new Error('ENOTFOUND')))
    const v = await checkTarget('nope.example.org', 443, env(resolve))
    expect(v).toEqual({ ok: false, reason: 'no-address', address: null })
    // The same status as every refusal: the app can't tell a missing name from a private one.
    expect(verdictStatus(v)).toBe(403)
  })

  it("step 3, the host's addresses are read at each check", async () => {
    let host: string[] = []
    const resolve = () => Promise.resolve(['2a02:1234:5678:9a00::1'])
    expect(
      (
        await checkTarget(
          'example.com',
          443,
          env(resolve, () => host),
        )
      ).ok,
    ).toBe(true)
    host = ['2a02:1234:5678:9a00::20/64']
    expect(
      await checkTarget(
        'example.com',
        443,
        env(resolve, () => host),
      ),
    ).toMatchObject({
      ok: false,
      reason: 'host-address',
    })
  })

  it('refusals answer 403, allowed 200', () => {
    expect(verdictStatus({ ok: true, address: PUBLIC })).toBe(200)
    expect(verdictStatus({ ok: false, reason: 'host-address', address: PUBLIC })).toBe(403)
  })
})

describe("step 3, the Mac's interfaces as on-link prefixes", () => {
  it('every address with its prefix, both families', () => {
    expect(
      hostPrefixes({
        lo0: [
          { address: '127.0.0.1', netmask: '255.0.0.0', cidr: '127.0.0.1/8' },
          { address: '::1', netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', cidr: '::1/128' },
        ],
        en0: [
          { address: '192.168.1.20', netmask: '255.255.255.0', cidr: null },
          { address: '2a02:1234:5678:9a00::20', netmask: 'ffff:ffff:ffff:ffff::' },
          { address: 'fe80::1c2d:3e4f:5a6b:7c8d', netmask: 'ffff:ffff:ffff:ffff::' },
        ],
        utun3: undefined,
      }),
    ).toEqual([
      '127.0.0.1/8',
      '127.0.0.1',
      '::1/128',
      '::1',
      '192.168.1.20/24',
      '192.168.1.20',
      '2a02:1234:5678:9a00::20/56',
      '2a02:1234:5678:9a00::20',
      'fe80::1c2d:3e4f:5a6b:7c8d/64',
      'fe80::1c2d:3e4f:5a6b:7c8d',
    ])
  })

  it('a global IPv6 address stands for its site: /56 even when it says /128 (DHCPv6)', () => {
    expect(
      hostPrefixes({
        en0: [
          {
            address: '2a02:1234:5678:9a00::20',
            netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
          },
        ],
      }),
    ).toEqual(['2a02:1234:5678:9a00::20/56', '2a02:1234:5678:9a00::20'])
    // A guest network's /64 next to the Mac's is refused; the next site is not.
    const host = hostPrefixes({
      en0: [{ address: '2a02:1234:5678:9a00::20', netmask: 'ffff:ffff:ffff:ffff::' }],
    })
    expect(egressAllowed(['2a02:1234:5678:9a01::1'], host)).toBe(false)
    expect(egressAllowed(['2a02:1234:5678:9b00::1'], host)).toBe(true)
  })

  it("a netmask that isn't one run of ones refuses the whole family (fails closed)", () => {
    expect(hostPrefixes({ en0: [{ address: '81.2.69.160', netmask: '255.0.255.0' }] })).toEqual([
      '0.0.0.0/0',
      '81.2.69.160',
    ])
    expect(hostPrefixes({ en0: [{ address: '2a02::1', netmask: 'garbage' }] })).toEqual([
      '::/0',
      '2a02::1',
    ])
  })
})

describe("step 2, the network's NAT64 prefix from ipv4only.arpa", () => {
  it('an answer ending in 192.0.0.170/171 gives its /96; any other layout its /32', () => {
    expect(
      nat64FromAnswers([
        '2001:67c:2b0:db32::c000:aa',
        '2001:67c:2b0:db32::c000:ab',
        '2001:db8:c000:2:aa::',
        '192.0.0.170',
        'junk',
      ]),
    ).toEqual([
      '2001:67c:2b0:db32::c000:aa/96',
      '2001:67c:2b0:db32::c000:ab/96',
      '2001:db8:c000:2:aa::/32',
    ])
  })
})

describe('headers forwarded', () => {
  it('a chunked request body goes on chunked; Host is the target', () => {
    expect(
      upstreamRequestHeaders(
        { host: 'x', 'transfer-encoding': 'chunked', 'proxy-authorization': 'Basic y' },
        'example.com',
      ),
    ).toEqual({ host: 'example.com', 'transfer-encoding': 'chunked' })
    expect(upstreamRequestHeaders({ 'content-length': '3' }, 'example.com')).toEqual({
      'content-length': '3',
      host: 'example.com',
    })
  })

  it('the secret and hop-by-hop headers never leave; Connection-named headers dropped', () => {
    expect(
      forwardHeaders({
        host: 'example.com',
        'proxy-authorization': 'Basic xyz',
        'proxy-connection': 'keep-alive',
        connection: 'keep-alive, X-Secret',
        'x-secret': '1',
        'keep-alive': 'timeout=5',
        upgrade: 'websocket',
        te: 'trailers',
        'transfer-encoding': 'chunked',
        accept: 'text/html',
        'set-cookie': ['a=1', 'b=2'],
        'x-none': undefined,
      }),
    ).toEqual({ accept: 'text/html', 'set-cookie': ['a=1', 'b=2'] })
  })
})

describe('step 6, 50 connections and 5 MB/s per session', () => {
  it('the 51st upstream connection is refused', () => {
    expect(underConnectionCap(49)).toBe(true)
    expect(underConnectionCap(50)).toBe(false)
  })

  it("the first second's 5 MB pass at once; more waits at 5 MB/s", () => {
    const rate = 5_000_000
    let b = fullBucket(0)
    let r = bucketTake(b, 0, 5_000_000)
    expect(r.waitMs).toBe(0)
    b = r.bucket
    r = bucketTake(b, 0, 1_000_000)
    expect(r.waitMs).toBe(200)
    b = r.bucket
    // Half a second later 2.5 MB came back, 1 MB of it owed.
    r = bucketTake(b, 500, 1_500_000)
    expect(r.waitMs).toBe(0)
    // The bucket never holds more than a second's worth.
    r = bucketTake(fullBucket(0), 60_000, rate + 1)
    expect(r.waitMs).toBe(1)
    // A clock that moves back adds nothing.
    r = bucketTake({ tokens: 0, at: 1000 }, 0, 5_000)
    expect(r.waitMs).toBe(1)
  })
})
