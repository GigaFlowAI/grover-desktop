import {
  EGRESS_LIMITS,
  EGRESS_PORTS,
  EGRESS_REFUSED_V4,
  EGRESS_REFUSED_V6,
  dialAddress,
  egressAllowed,
  egressName,
  egressPortAllowed,
  egressTarget,
  egressVerdict,
  embeddedIpv4,
  ipBytes,
  ipPublic,
  parseCidr,
} from './egress'

// the shared
// public-unicast allow-list both hosts' egress proxies use. Every range the design names
// is refused at its first and last address, and the addresses either side of it are allowed when
// they are public.

const PUBLIC_V4 = '93.184.216.34'
const PUBLIC_V6 = '2606:2800:220:1:248:1893:25c8:1946'

describe('step 1, the IPv4 ranges the design names are refused, their neighbours allowed', () => {
  it.each([
    // [address, allowed, why]
    ['0.0.0.0', false, '0.0.0.0/8 first'],
    ['0.255.255.255', false, '0.0.0.0/8 last'],
    ['1.0.0.0', true, 'after 0/8'],
    ['9.255.255.255', true, 'before 10/8'],
    ['10.0.0.0', false, '10/8 first'],
    ['10.255.255.255', false, '10/8 last'],
    ['11.0.0.0', true, 'after 10/8'],
    ['100.63.255.255', true, 'before 100.64/10'],
    ['100.64.0.0', false, '100.64/10 first'],
    ['100.127.255.255', false, '100.64/10 last'],
    ['100.128.0.0', true, 'after 100.64/10'],
    ['126.255.255.255', true, 'before 127/8'],
    ['127.0.0.1', false, 'loopback'],
    ['127.255.255.255', false, '127/8 last'],
    ['128.0.0.0', true, 'after 127/8'],
    ['169.253.255.255', true, 'before 169.254/16'],
    ['169.254.169.254', false, 'cloud metadata'],
    ['169.254.0.0', false, '169.254/16 first'],
    ['169.254.255.255', false, '169.254/16 last'],
    ['169.255.0.0', true, 'after 169.254/16'],
    ['172.15.255.255', true, 'before 172.16/12'],
    ['172.16.0.0', false, '172.16/12 first'],
    ['172.31.255.255', false, '172.16/12 last'],
    ['172.32.0.0', true, 'after 172.16/12'],
    ['192.0.0.0', false, '192.0.0/24 first'],
    ['192.0.0.9', false, '192.0.0.9 (PCP anycast, still refused)'],
    ['192.0.0.255', false, '192.0.0/24 last'],
    ['192.0.1.0', true, 'between 192.0.0/24 and 192.0.2/24'],
    ['192.0.2.1', false, 'TEST-NET-1'],
    ['192.0.3.0', true, 'after TEST-NET-1'],
    ['192.88.99.1', false, '6to4 relay anycast'],
    ['192.167.255.255', true, 'before 192.168/16'],
    ['192.168.0.0', false, '192.168/16 first'],
    ['192.168.1.1', false, 'a home router'],
    ['192.168.255.255', false, '192.168/16 last'],
    ['192.169.0.0', true, 'after 192.168/16'],
    ['198.17.255.255', true, 'before 198.18/15'],
    ['198.18.0.0', false, '198.18/15 first'],
    ['198.19.255.255', false, '198.18/15 last'],
    ['198.20.0.0', true, 'after 198.18/15'],
    ['198.51.100.7', false, 'TEST-NET-2'],
    ['203.0.113.7', false, 'TEST-NET-3'],
    ['223.255.255.255', true, 'before 224/4'],
    ['224.0.0.0', false, 'multicast first'],
    ['239.255.255.255', false, 'multicast last'],
    ['240.0.0.0', false, '240/4 first'],
    ['255.255.255.255', false, 'limited broadcast'],
    ['8.8.8.8', true, 'public'],
    [PUBLIC_V4, true, 'public'],
  ])('%s allowed=%s (%s)', (address, allowed) => {
    expect(ipPublic(address)).toBe(allowed)
    expect(egressAllowed([address], [])).toBe(allowed)
  })
})

// Independent arithmetic (not the rule's own): each block's first and last address, and its
// neighbours unless they fall in another refused block.
const v4ToInt = (s: string) => s.split('.').reduce((n, p) => n * 256 + Number(p), 0)
const intToV4 = (n: number) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.')
const v4Blocks = EGRESS_REFUSED_V4.map(({ cidr }) => {
  const [base, len] = cidr.split('/') as [string, string]
  const first = v4ToInt(base)
  return { cidr, first, last: first + 2 ** (32 - Number(len)) - 1 }
})
const inAnyV4 = (n: number) => v4Blocks.some((b) => n >= b.first && n <= b.last)

describe('step 1, every block of the IPv4 registry table, at both edges', () => {
  it.each(v4Blocks)('$cidr is refused at both ends, its public neighbours allowed', (b) => {
    expect(ipPublic(intToV4(b.first))).toBe(false)
    expect(ipPublic(intToV4(b.last))).toBe(false)
    for (const n of [b.first - 1, b.last + 1])
      if (n >= 0 && n <= 0xffffffff) expect(ipPublic(intToV4(n))).toBe(!inAnyV4(n))
  })

  it('the table holds every range the design names', () => {
    const named = EGRESS_REFUSED_V4.map((b) => b.cidr)
    for (const c of [
      '0.0.0.0/8',
      '10.0.0.0/8',
      '127.0.0.0/8',
      '172.16.0.0/12',
      '192.168.0.0/16',
      '100.64.0.0/10',
      '169.254.0.0/16',
      '198.18.0.0/15',
      '240.0.0.0/4',
      '224.0.0.0/4',
    ])
      expect(named).toContain(c)
  })
})

describe('step 1, IPv6 is allowed only as public global unicast', () => {
  it.each([
    ['::', false, 'unspecified'],
    ['::1', false, 'loopback'],
    ['fe80::1', false, 'link-local'],
    ['febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff', false, 'link-local last'],
    ['fec0::1', false, 'site-local'],
    ['fc00::1', false, 'ULA first half'],
    ['fd12:3456:789a::1', false, 'ULA'],
    ['fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', false, 'ULA last'],
    ['ff02::1', false, 'multicast'],
    ['ff05::1:3', false, 'multicast'],
    ['100::1', false, 'discard-only'],
    ['64:ff9b:1::a00:1', false, 'local-use NAT64 (RFC 8215)'],
    ['1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', false, 'just below 2000::/3'],
    ['2000::', true, '2000::/3 first'],
    ['2000::1', true, 'global unicast'],
    ['2001::1', false, 'Teredo / IETF protocol assignments'],
    ['2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff', false, '2001::/23 last'],
    ['2001:200::1', true, 'after 2001::/23 (WIDE)'],
    ['2001:2::1', false, 'benchmarking'],
    ['2001:db7:ffff:ffff:ffff:ffff:ffff:ffff', true, 'before documentation'],
    ['2001:db8::1', false, 'documentation'],
    ['2001:db8:ffff:ffff:ffff:ffff:ffff:ffff', false, 'documentation last'],
    ['2001:db9::', true, 'after documentation'],
    ['2001:4860:4860::8888', true, 'public'],
    ['2620:4f:8000::1', false, 'AS112 direct delegation'],
    ['2620:4f:8001::1', true, 'after AS112 direct delegation'],
    ['3ffe:ffff::1', true, 'before 3fff::/20'],
    ['3fff::1', false, 'documentation (3fff::/20)'],
    ['3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff', false, '3fff::/20 last'],
    ['3fff:1000::', true, 'after 3fff::/20'],
    ['4000::1', false, 'just above 2000::/3'],
    ['5f00::1', false, 'SRv6 SIDs'],
    [PUBLIC_V6, true, 'public'],
    ['[2001:4860:4860::8888]', true, 'bracketed'],
  ])('%s allowed=%s (%s)', (address, allowed) => {
    expect(ipPublic(address)).toBe(allowed)
  })

  it('the IPv6 table holds the blocks inside 2000::/3', () => {
    expect(EGRESS_REFUSED_V6.map((b) => b.cidr)).toEqual(
      expect.arrayContaining(['2001::/23', '2001:db8::/32', '3fff::/20']),
    )
  })
})

describe('step 2, IPv4 carried in IPv6 is decoded and checked as IPv4', () => {
  it.each([
    // IPv4-mapped
    ['::ffff:127.0.0.1', false, '127.0.0.1'],
    ['::ffff:7f00:1', false, '127.0.0.1'],
    ['::FFFF:169.254.169.254', false, '169.254.169.254'],
    ['::ffff:10.0.0.1', false, '10.0.0.1'],
    ['::ffff:8.8.8.8', true, '8.8.8.8'],
    ['0:0:0:0:0:ffff:c0a8:0101', false, '192.168.1.1'],
    // IPv4-compatible (deprecated): refused even when public
    ['::127.0.0.1', false, '127.0.0.1'],
    ['::7f00:1', false, '127.0.0.1'],
    ['::8.8.8.8', false, '8.8.8.8'],
    // NAT64 well-known prefix: allowed only for public IPv4
    ['64:ff9b::127.0.0.1', false, '127.0.0.1'],
    ['64:ff9b::a9fe:a9fe', false, '169.254.169.254'],
    ['64:ff9b::c0a8:101', false, '192.168.1.1'],
    ['64:ff9b::808:808', true, '8.8.8.8'],
    ['64:ff9b::', false, '0.0.0.0'],
    // 6to4
    ['2002:7f00:1::', false, '127.0.0.1'],
    ['2002:c0a8:101::1', false, '192.168.1.1'],
    ['2002:a9fe:a9fe::', false, '169.254.169.254'],
    ['2002:a00:1::1', false, '10.0.0.1'],
    ['2002:808:808::1', true, '8.8.8.8'],
    // Teredo: client is the last 32 bits inverted; refused whatever it carries
    ['2001:0:4136:e378:8000:63bf:80ff:fffe', false, '127.0.0.1'],
    ['2001:0:4136:e378:8000:63bf:f7f7:f7f7', false, '8.8.8.8'],
  ])('%s allowed=%s (carries %s)', (address, allowed, v4) => {
    expect(embeddedIpv4(address)).toBe(v4)
    expect(ipPublic(address)).toBe(allowed)
  })

  it('a refused embedded IPv4 says so', () => {
    expect(egressVerdict(['64:ff9b::7f00:1'], [])).toEqual({
      ok: false,
      reason: 'embedded-not-public',
      address: '64:ff9b::7f00:1',
    })
  })

  it(':: and ::1 carry no IPv4', () => {
    expect(embeddedIpv4('::')).toBeNull()
    expect(embeddedIpv4('::1')).toBeNull()
  })
})

describe("step 3, the host's own addresses and on-link prefixes are refused", () => {
  const host = [
    '192.168.1.20/24',
    '2a02:1234:5678:9a00::/64',
    '2a02:1234:5678:9a00::20/64',
    '127.0.0.1/8',
  ]

  it.each([
    ['2a02:1234:5678:9a00::1', false, "a neighbour on the home LAN's public /64"],
    ['2a02:1234:5678:9a00:ffff:ffff:ffff:ffff', false, "the /64's last address"],
    ['2a02:1234:5678:9a01::1', true, 'the next /64'],
    ['2a02:1234:5678:99ff:ffff:ffff:ffff:ffff', true, 'the /64 before'],
  ])('%s allowed=%s (%s)', (address, allowed) => {
    expect(egressAllowed([address], host)).toBe(allowed)
  })

  it("a public address on the Mac's own interface is refused", () => {
    expect(egressVerdict(['81.2.69.160'], ['81.2.69.160/32'])).toEqual({
      ok: false,
      reason: 'host-address',
      address: '81.2.69.160',
    })
    expect(egressAllowed(['81.2.69.161'], ['81.2.69.160/32'])).toBe(true)
    expect(egressAllowed(['81.2.69.161'], ['81.2.69.160/29'])).toBe(false)
    expect(egressAllowed(['81.2.69.168'], ['81.2.69.160/29'])).toBe(true)
  })

  it("the host's address is refused through mapped, NAT64 and 6to4 forms too", () => {
    const own = ['81.2.69.160/32']
    expect(egressAllowed(['::ffff:81.2.69.160'], own)).toBe(false)
    expect(egressAllowed(['64:ff9b::5102:45a0'], own)).toBe(false)
    expect(egressAllowed(['2002:5102:45a0::1'], own)).toBe(false)
  })

  it('bare host addresses are one host; a malformed one refuses everything (fail closed)', () => {
    expect(egressAllowed([PUBLIC_V4], [PUBLIC_V4])).toBe(false)
    expect(egressVerdict([PUBLIC_V4], ['not-an-address'])).toEqual({
      ok: false,
      reason: 'bad-address',
      address: 'not-an-address',
    })
    expect(egressAllowed([PUBLIC_V4], ['10.0.0.0/33'])).toBe(false)
  })

  it("the box passes its provider's ranges the same way", () => {
    expect(egressAllowed(['34.1.2.3'], ['34.0.0.0/8'])).toBe(false)
  })
})

describe("step 2, the network's own NAT64 prefix is decoded too", () => {
  const nsp = ['2001:67c:2b0:db32::/96']

  it.each([
    ['2001:67c:2b0:db32::a00:5', false, 'embedded-not-public'],
    ['2001:67c:2b0:db32::a9fe:a9fe', false, 'embedded-not-public'],
    ['2001:67c:2b0:db32::7f00:1', false, 'embedded-not-public'],
    ['2001:67c:2b0:db32::808:808', true, null],
  ])('%s allowed=%s', (address, allowed, reason) => {
    const v = egressVerdict([address], [], nsp)
    expect(v.ok).toBe(allowed)
    if (!v.ok) expect(v.reason).toBe(reason)
    // Without the prefix it is plain global unicast: the reason the proxy passes it in.
    expect(egressAllowed([address], [])).toBe(true)
  })

  it('a prefix of another length is refused whole; the host check still applies', () => {
    expect(egressVerdict(['2001:67c:2b0:db32::808:808'], [], ['2001:67c:2b0::/48'])).toMatchObject({
      ok: false,
      reason: 'not-public',
    })
    expect(egressAllowed(['2001:67c:2b0:db32::5102:45a0'], ['81.2.69.160'], nsp)).toBe(false)
    expect(egressVerdict([PUBLIC_V4], [], ['nope'])).toMatchObject({
      ok: false,
      reason: 'bad-address',
    })
  })
})

describe('steps 1, 5, every address must pass; the verdict names the one to dial', () => {
  it('one bad address among many refuses the name (rebinding with two answers)', () => {
    expect(egressVerdict([PUBLIC_V4, '127.0.0.1'], [])).toEqual({
      ok: false,
      reason: 'not-public',
      address: '127.0.0.1',
    })
    expect(egressAllowed(['127.0.0.1', PUBLIC_V4], [])).toBe(false)
  })

  it('no address is refused', () => {
    expect(egressVerdict([], [])).toEqual({ ok: false, reason: 'no-address', address: null })
  })

  it('garbage is refused, never guessed', () => {
    for (const bad of [
      '',
      'localhost',
      '127.1',
      '0x7f000001',
      '2130706433',
      '010.0.0.1',
      '1.2.3',
      '1.2.3.4.5',
      '256.1.1.1',
      'fe80::1%en0',
      '::ffff:1.2.3',
      '1:2:3:4:5:6:7:8:9',
      '1::2::3',
      ':1::',
      '1:::2',
      ' 8.8.8.8',
    ])
      expect(egressVerdict([bad], [])).toMatchObject({ ok: false, reason: 'bad-address' })
  })

  it('allowed dials the first address, mapped IPv6 as IPv4', () => {
    expect(egressVerdict([PUBLIC_V4, '8.8.8.8'], [])).toEqual({ ok: true, address: PUBLIC_V4 })
    expect(egressVerdict(['::ffff:8.8.8.8'], [])).toEqual({ ok: true, address: '8.8.8.8' })
    expect(egressVerdict(['2001:4860:4860::8888'], [])).toEqual({
      ok: true,
      address: '2001:4860:4860:0:0:0:0:8888',
    })
    expect(dialAddress('nope')).toBeNull()
  })
})

describe('step 4, names', () => {
  it.each([
    ['example.com', 'example.com'],
    ['API.Example.COM.', 'api.example.com'],
    ['xn--bcher-kva.example', null],
    ['xn--bcher-kva.de', 'xn--bcher-kva.de'],
    ['_dmarc.example.org', '_dmarc.example.org'],
    ['localhost', null],
    ['printer', null],
    ['intranet.', null],
    ['nas.local', null],
    ['NAS.LOCAL.', null],
    ['foo.localhost', null],
    ['db.internal', null],
    ['metadata.google.internal', null],
    ['router.home.arpa', null],
    ['1.0.0.127.in-addr.arpa', null],
    ['git.corp', null],
    ['nas.lan', null],
    ['x.onion', null],
    ['127.1', null],
    ['0x7f.0.0.1', null],
    ['10.0.0.1.', null],
    ['a..b.com', null],
    ['-a.com', null],
    ['a-.com', null],
    ['a b.com', null],
    ['a%2e.com', null],
    ['bücher.de', null],
    ['', null],
    ['.', null],
    [`${'a'.repeat(64)}.com`, null],
    [`${'a.'.repeat(126)}com`, null],
  ])('%j reads as %j', (raw, want) => {
    expect(egressName(raw)).toBe(want)
  })

  it.each([
    ['8.8.8.8', { kind: 'address', address: '8.8.8.8' }],
    ['[::1]', { kind: 'address', address: '::1' }],
    ['[2001:4860:4860::8888]', { kind: 'address', address: '2001:4860:4860::8888' }],
    ['[fe80::1%25en0]', { kind: 'refused' }],
    ['[example.com]', { kind: 'refused' }],
    ['::1', { kind: 'refused' }],
    ['example.com', { kind: 'name', name: 'example.com' }],
    ['nas.local', { kind: 'refused' }],
    ['127.000.0.1', { kind: 'refused' }],
    ['2130706433', { kind: 'refused' }],
  ])('target %j is %j', (raw, want) => {
    expect(egressTarget(raw)).toEqual(want)
  })
})

describe('steps 5, 6, ports and per-session limits', () => {
  it.each([
    [80, true],
    [443, true],
    [22, false],
    [25, false],
    [8080, false],
    [8443, false],
    [0, false],
    [65535, false],
  ])('port %d allowed=%s', (port, ok) => {
    expect(egressPortAllowed(port)).toBe(ok)
  })

  it('80 and 443 only; 50 connections and 5 MB/s per session', () => {
    expect(EGRESS_PORTS).toEqual([80, 443])
    expect(EGRESS_LIMITS).toEqual({ connections: 50, bytesPerSecond: 5_000_000 })
  })
})

describe('the address reader', () => {
  it.each([
    ['1.2.3.4', [1, 2, 3, 4]],
    ['::', new Array(16).fill(0)],
    ['::1', [...new Array(15).fill(0), 1]],
    ['1::', [0, 1, ...new Array(14).fill(0)]],
    ['::ffff:1.2.3.4', [...new Array(10).fill(0), 255, 255, 1, 2, 3, 4]],
    ['1:2:3:4:5:6:1.2.3.4', [0, 1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 1, 2, 3, 4]],
  ])('%s', (raw, bytes) => {
    expect(ipBytes(raw)).toEqual(bytes)
  })

  it('CIDRs', () => {
    expect(parseCidr('10.0.0.0/8')).toEqual({ bytes: [10, 0, 0, 0], len: 8 })
    expect(parseCidr('::1')).toMatchObject({ len: 128 })
    expect(parseCidr('10.0.0.0/33')).toBeNull()
    expect(parseCidr('10.0.0.0/x')).toBeNull()
    expect(parseCidr('::/129')).toBeNull()
  })
})
