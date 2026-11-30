// @vitest-environment node
// The link preview function (PROTOCOL.md section 13.4) with a mocked network: who it answers, what
// it refuses to fetch, redirects, limits, and that it reads pages exactly as the app does.

import { describe, expect, it } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../core/crypto/bytes.ts'
import { previewAuthHeader, verifyPreviewAuth, PREVIEW_AUTH_WINDOW_S } from '../core/owner/request-auth.ts'
import { metadataFromHtml } from '../core/services/page-metadata.ts'
import { parseHtmlLite } from '../core/services/html-lite.ts'
import * as pages from '../core/testing/page-fixtures.ts'
import { isIpLiteral, isPublicAddress, isPublicIpv4, isPublicIpv6, ipv6Groups } from './address.ts'
import { createPreviewHandler, MAX_REDIRECTS, USER_AGENT, type FetchResponse, type PreviewNetwork, type ResolvedAddress } from './preview.ts'

const ENDPOINT = 'https://hippo.example/api/preview'
const NOW = Date.UTC(2026, 10, 1)
const enc = new TextEncoder()

describe('addresses the function may connect to', () => {
  it('allows public IPv4 and refuses every private, local and reserved range', () => {
    for (const ip of ['93.184.216.34', '8.8.8.8', '1.1.1.1', '172.15.0.1', '172.32.0.1', '100.63.0.1', '100.128.0.1']) expect(isPublicIpv4(ip)).toBe(true)
    for (const ip of ['0.0.0.0', '10.1.2.3', '127.0.0.1', '169.254.169.254', '169.254.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '100.127.255.255', '192.0.0.8', '192.0.2.1', '198.18.0.1', '198.19.1.1', '198.51.100.7', '203.0.113.9', '224.0.0.1', '239.1.1.1', '240.0.0.1', '255.255.255.255', '192.88.99.1', '1.2.3', '256.1.1.1']) {
      expect(isPublicIpv4(ip), ip).toBe(false)
    }
  })

  it('allows global IPv6 only, and judges mapped and NAT64 addresses by their IPv4 part', () => {
    expect(ipv6Groups('2606:4700::6810:84e5')).toEqual([0x2606, 0x4700, 0, 0, 0, 0, 0x6810, 0x84e5])
    expect(ipv6Groups('::ffff:127.0.0.1')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x7f00, 1])
    for (const ip of ['2606:4700::6810:84e5', '2a00:1450:4001:82b::200e', '::ffff:93.184.216.34', '64:ff9b::808:808']) expect(isPublicIpv6(ip), ip).toBe(true)
    for (const ip of ['::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2001:db8::1', '2002:c000:0201::1', '2001:0::1', '2001:10::1', 'fe80::1%eth0', '1::2::3', 'zz::1', '[::1]']) {
      expect(isPublicIpv6(ip), ip).toBe(false)
    }
    expect(isPublicAddress('8.8.8.8', 4)).toBe(true)
    expect(isPublicAddress('8.8.8.8', 6)).toBe(false)
    expect(isIpLiteral('127.0.0.1')).toBe(true)
    expect(isIpLiteral('[::1]')).toBe(true)
    expect(isIpLiteral('shop.example.com')).toBe(false)
  })
})

describe('request signature', () => {
  const sk = bytesToHex(generateSecretKey())
  const owner = getPublicKey(Buffer.from(sk, 'hex'))
  const body = JSON.stringify({ url: 'https://shop.example.com/p/1' })
  const header = previewAuthHeader(sk, { url: ENDPOINT, method: 'POST', body }, NOW)
  const expect_ = { ownerPubkey: owner, url: ENDPOINT, method: 'POST' as const, body, nowMs: NOW }

  it('accepts the owner, bound to path, method, body and time', () => {
    expect(verifyPreviewAuth(header, expect_)).toEqual({ ok: true })
    // Another host of the same deployment is fine; another path is not.
    expect(verifyPreviewAuth(header, { ...expect_, url: 'https://hippo-abc.vercel.app/api/preview' })).toEqual({ ok: true })
    expect(verifyPreviewAuth(header, { ...expect_, url: 'https://hippo.example/api/other' })).toEqual({ ok: false, reason: 'wrong-request' })
    expect(verifyPreviewAuth(header, { ...expect_, body: JSON.stringify({ url: 'https://evil.example/' }) })).toEqual({ ok: false, reason: 'wrong-request' })
    expect(verifyPreviewAuth(header, { ...expect_, nowMs: NOW + (PREVIEW_AUTH_WINDOW_S + 2) * 1000 })).toEqual({ ok: false, reason: 'expired' })
    expect(verifyPreviewAuth(header, { ...expect_, nowMs: NOW - (PREVIEW_AUTH_WINDOW_S + 2) * 1000 })).toEqual({ ok: false, reason: 'expired' })
  })

  it('refuses anyone else and anything malformed', () => {
    expect(verifyPreviewAuth(header, { ...expect_, ownerPubkey: getPublicKey(generateSecretKey()) })).toEqual({ ok: false, reason: 'not-owner' })
    expect(verifyPreviewAuth(null, expect_)).toEqual({ ok: false, reason: 'missing' })
    expect(verifyPreviewAuth('Bearer x', expect_)).toEqual({ ok: false, reason: 'malformed' })
    expect(verifyPreviewAuth('Nostr !!!', expect_)).toEqual({ ok: false, reason: 'malformed' })
    expect(verifyPreviewAuth(`Nostr ${'A'.repeat(5000)}`, expect_)).toEqual({ ok: false, reason: 'malformed' })
    const event = JSON.parse(Buffer.from(header.slice(6), 'base64').toString()) as { sig: string }
    const forged = `Nostr ${Buffer.from(JSON.stringify({ ...event, sig: 'ab'.repeat(64) })).toString('base64')}`
    expect(verifyPreviewAuth(forged, expect_)).toEqual({ ok: false, reason: 'signature' })
  })
})

interface Site {
  addresses?: ResolvedAddress[]
  status?: number
  headers?: Record<string, string>
  body?: string
}

function fakeNetwork(sites: Record<string, Site>) {
  const requests: { url: string; address: string; headers: Record<string, string> }[] = []
  const resolved: string[] = []
  const network: PreviewNetwork = {
    async resolve(host) {
      resolved.push(host)
      const s = sites[host]
      if (!s) throw new Error('ENOTFOUND')
      return s.addresses ?? [{ address: '93.184.216.34', family: 4 }]
    },
    async request({ url, address, headers, maxBytes }): Promise<FetchResponse> {
      requests.push({ url: url.href, address: address.address, headers })
      const s = sites[url.hostname]
      if (!s) throw new Error('ECONNREFUSED')
      const bytes = enc.encode(s.body ?? '')
      return { status: s.status ?? 200, headers: { 'content-type': 'text/html; charset=utf-8', ...(s.headers ?? {}) }, body: bytes.slice(0, maxBytes), truncated: bytes.length > maxBytes }
    },
  }
  return { network, requests, resolved }
}

describe('the handler', () => {
  const sk = bytesToHex(generateSecretKey())
  const owner = getPublicKey(Buffer.from(sk, 'hex'))
  const call = (handler: (r: Request) => Promise<Response>, link: string, opts: { key?: string; now?: number; method?: string } = {}) => {
    const body = JSON.stringify({ url: link })
    return handler(
      new Request(ENDPOINT, {
        method: opts.method ?? 'POST',
        headers: { 'content-type': 'application/json', authorization: previewAuthHeader(opts.key ?? sk, { url: ENDPOINT, method: 'POST', body }, opts.now ?? NOW) },
        ...(opts.method === 'GET' ? {} : { body }),
      }),
    )
  }

  it('answers 404 to everything on a site without an owner', async () => {
    const h = createPreviewHandler({ owner: undefined, network: fakeNetwork({}).network, now: () => NOW })
    expect((await h(new Request(ENDPOINT))).status).toBe(404)
    expect((await call(h, 'https://shop.example.com/')).status).toBe(404)
  })

  it('says it is there to a GET, and refuses unsigned, foreign and stale requests without fetching', async () => {
    const fake = fakeNetwork({ 'shop.example.com': { body: pages.OG_ONLY } })
    const h = createPreviewHandler({ owner, network: fake.network, now: () => NOW })
    const get = await h(new Request(ENDPOINT))
    expect(get.status).toBe(200)
    expect(await get.json()).toEqual({ service: 'hippo-preview', v: 1 })
    expect((await h(new Request(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"url":"https://shop.example.com/"}' }))).status).toBe(401)
    expect((await call(h, 'https://shop.example.com/', { key: bytesToHex(generateSecretKey()) })).status).toBe(403)
    expect((await call(h, 'https://shop.example.com/', { now: NOW - 5 * 60_000 })).status).toBe(401)
    expect((await h(new Request(ENDPOINT, { method: 'PUT' }))).status).toBe(405)
    expect((await h(new Request(ENDPOINT, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' }))).status).toBe(415)
    expect((await h(new Request(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(5000) }))).status).toBe(413)
    expect(fake.requests).toEqual([])
  })

  it('reads the page for the owner with the same parsing as the app, sending nothing personal', async () => {
    const fake = fakeNetwork({ 'shop.example.com': { body: pages.BOTH } })
    const h = createPreviewHandler({ owner, network: fake.network, now: () => NOW })
    const res = await call(h, 'https://shop.example.com/p/1?utm_source=x#frag')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = (await res.json()) as { kind: string; patch: unknown }
    expect(body).toEqual({ kind: 'found', patch: metadataFromHtml(pages.BOTH, 'https://shop.example.com/p/1', parseHtmlLite) })
    expect(fake.requests).toHaveLength(1)
    expect(fake.requests[0]?.url).toBe('https://shop.example.com/p/1')
    expect(fake.requests[0]?.headers['User-Agent']).toBe(USER_AGENT)
    expect(Object.keys(fake.requests[0]?.headers ?? {}).map((k) => k.toLowerCase())).not.toContain('cookie')
  })

  it('refuses private targets before any request: IP literals, local names, other ports and schemes', async () => {
    const fake = fakeNetwork({})
    const h = createPreviewHandler({ owner, network: fake.network, now: () => NOW })
    for (const link of ['http://shop.example.com/', 'https://127.0.0.1/', 'https://[::1]/', 'https://169.254.169.254/latest/meta-data/', 'https://localhost/', 'https://printer.local/', 'https://intranet/', 'https://shop.example.com:8443/', 'https://user:pw@shop.example.com/', 'file:///etc/passwd']) {
      const body = (await (await call(h, link)).json()) as { kind: string }
      expect(body.kind, link).toBe('invalid-url')
    }
    expect(fake.requests).toEqual([])
  })

  it('refuses a name that resolves to any private address, and connects only to the checked one', async () => {
    const fake = fakeNetwork({
      'rebind.example.com': { addresses: [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.5', family: 4 }] },
      'meta.example.com': { addresses: [{ address: '::ffff:169.254.169.254', family: 6 }] },
      'ok.example.com': { addresses: [{ address: '2606:4700::1', family: 6 }], body: pages.OG_ONLY },
    })
    const h = createPreviewHandler({ owner, network: fake.network, now: () => NOW })
    expect(((await (await call(h, 'https://rebind.example.com/')).json()) as { kind: string }).kind).toBe('invalid-url')
    expect(((await (await call(h, 'https://meta.example.com/')).json()) as { kind: string }).kind).toBe('invalid-url')
    expect(((await (await call(h, 'https://ok.example.com/')).json()) as { kind: string }).kind).toBe('found')
    expect(fake.requests.map((r) => r.address)).toEqual(['2606:4700::1'])
  })

  it('checks every redirect again and stops after the limit', async () => {
    const fake = fakeNetwork({
      'a.example.com': { status: 302, headers: { location: 'https://b.example.com/p' } },
      'b.example.com': { body: pages.OG_ONLY },
      'evil.example.com': { status: 301, headers: { location: 'https://127.0.0.1/admin' } },
      'inner.example.com': { status: 302, headers: { location: 'https://internal.example.com/' } },
      'internal.example.com': { addresses: [{ address: '192.168.0.10', family: 4 }] },
      'loop.example.com': { status: 302, headers: { location: 'https://loop.example.com/again' } },
    })
    const h = createPreviewHandler({ owner, network: fake.network, now: () => NOW })
    expect(((await (await call(h, 'https://a.example.com/')).json()) as { kind: string }).kind).toBe('found')
    expect(((await (await call(h, 'https://evil.example.com/')).json()) as { kind: string }).kind).toBe('invalid-url')
    expect(((await (await call(h, 'https://inner.example.com/')).json()) as { kind: string }).kind).toBe('invalid-url')
    expect(fake.requests.some((r) => r.url.includes('internal') || r.url.includes('127.0.0.1'))).toBe(false)
    const before = fake.requests.length
    expect(await (await call(h, 'https://loop.example.com/')).json()).toEqual({ kind: 'failed', reason: 'network' })
    expect(fake.requests.length - before).toBe(MAX_REDIRECTS + 1)
  })

  it('reads only HTML, maps status codes, and times out', async () => {
    const fake = fakeNetwork({
      'json.example.com': { headers: { 'content-type': 'application/json' }, body: '{"title":"x"}' },
      'busy.example.com': { status: 429 },
      'down.example.com': { status: 503 },
      'gone.example.com': { status: 404, body: pages.OG_ONLY },
      'latin.example.com': { headers: { 'content-type': 'text/html; charset=windows-1252' }, body: '<title>Café</title>' },
    })
    const h = createPreviewHandler({ owner, network: fake.network, now: () => NOW })
    const kind = async (link: string) => (await (await call(h, link)).json()) as { kind: string; reason?: string }
    expect((await kind('https://json.example.com/')).kind).toBe('nothing-found')
    expect(await kind('https://busy.example.com/')).toEqual({ kind: 'failed', reason: 'rate-limited' })
    expect(await kind('https://down.example.com/')).toEqual({ kind: 'failed', reason: 'service-error' })
    expect((await kind('https://gone.example.com/')).kind).toBe('nothing-found')
    expect((await kind('https://nowhere.example.com/')).kind).toBe('failed')
    const slow: PreviewNetwork = { resolve: () => new Promise(() => undefined), request: () => new Promise(() => undefined) }
    const hs = createPreviewHandler({ owner, network: slow, now: () => NOW, timeoutMs: 30 })
    expect(await (await call(hs, 'https://slow.example.com/')).json()).toEqual({ kind: 'failed', reason: 'timeout' })
  })

  it('cuts a page at the size limit', async () => {
    const big = `<html><head><meta property="og:title" content="Big"></head><body>${'x'.repeat(3_000_000)}</body></html>`
    const fake = fakeNetwork({ 'big.example.com': { body: big } })
    let seenMax = 0
    const network: PreviewNetwork = {
      resolve: fake.network.resolve,
      request: (r) => {
        seenMax = r.maxBytes
        return fake.network.request(r)
      },
    }
    const h = createPreviewHandler({ owner, network, now: () => NOW })
    expect(((await (await call(h, 'https://big.example.com/')).json()) as { kind: string }).kind).toBe('found')
    expect(seenMax).toBe(1_500_000)
  })
})
