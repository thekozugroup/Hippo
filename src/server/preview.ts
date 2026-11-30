// The link preview function (`/api/preview` on Vercel), PROTOCOL.md section 13.4. It fetches a shop
// page for the site's owner and returns its name, picture and price, read with the same code the
// app uses (page-metadata.ts, through the DOM-free reader html-lite.ts).
//
// A web-standard handler (Request in, Response out) with the network injected, so it is unit tested
// with a mocked network and the end-to-end tests run it in place of the real function. The Node
// network (DNS, HTTPS) is in functions/node-network.ts; functions/preview-entry.ts wires both and is
// bundled into api/preview.js.
//
// It answers only requests signed by the site key (request-auth.ts) and does nothing at all on a
// site without an owner (404). Everything it fetches is hostile:
// - https only, port 443, no user name or password, a public host name (no IP literal, no
//   localhost, .local and similar), every address the name resolves to public (address.ts), and
//   the connection made to the address that was checked (no second DNS answer);
// - at most 5 redirects, each checked again the same way; one deadline for all of it (8 s);
// - at most 1.5 MB read; only HTML is read; no cookies are sent or kept; a fixed user agent that
//   says nothing about the person.

import { metadataFromHtml, PAGE_MAX_BYTES, PAGE_TIMEOUT_MS } from '../core/services/page-metadata.ts'
import { parseHtmlLite } from '../core/services/html-lite.ts'
import { previewRequestUrl, type LinkPreviewResult } from '../core/services/link-preview.ts'
import { isPublicHostname } from '../core/model/validate.ts'
import { verifyPreviewAuth } from '../core/owner/request-auth.ts'
import { isIpLiteral, isPublicAddress } from './address.ts'

export const PREVIEW_PATH = '/api/preview'
export const PREVIEW_SERVICE = 'hippo-preview'
export const MAX_REDIRECTS = 5
export const USER_AGENT = 'Mozilla/5.0 (compatible; HippoLinkPreview/1.0; +https://github.com/thekozugroup/Hippo)'
const MAX_REQUEST_BYTES = 4096

export interface ResolvedAddress {
  address: string
  family: number
}

export interface FetchResponse {
  status: number
  headers: Record<string, string>
  /** The body, decompressed, cut at `maxBytes`. */
  body: Uint8Array
  truncated: boolean
}

export interface PreviewNetwork {
  /** Every address a host name resolves to. */
  resolve(hostname: string): Promise<ResolvedAddress[]>
  /** One GET to `url`, connecting to exactly `address` (TLS still checks `url`'s host name). */
  request(r: { url: URL; address: ResolvedAddress; headers: Record<string, string>; signal: AbortSignal; maxBytes: number }): Promise<FetchResponse>
}

export interface PreviewOptions {
  /** The owner id's public key (hex), or undefined: then the function answers 404 to everything. */
  owner: string | undefined
  network: PreviewNetwork
  now?: () => number
  timeoutMs?: number
  maxBytes?: number
}

class Blocked extends Error {}
class Timeout extends Error {}

const HTML_TYPES = /^(text\/html|application\/xhtml\+xml)\b/i

function json(status: number, value: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...extra,
    },
  })
}

/** Throws Blocked unless the address may be fetched (the URL part; the DNS part is in `fetchPage`). */
export function checkTarget(url: URL): void {
  if (url.protocol !== 'https:' || url.username || url.password) throw new Blocked()
  if (url.port !== '' && url.port !== '443') throw new Blocked()
  if (isIpLiteral(url.hostname) || !isPublicHostname(url.hostname)) throw new Blocked()
}

function charsetOf(contentType: string): string {
  const m = /charset=\s*"?([A-Za-z0-9._:-]{1,40})/i.exec(contentType)
  return m?.[1] ?? 'utf-8'
}

function decode(body: Uint8Array, contentType: string): string {
  try {
    return new TextDecoder(charsetOf(contentType), { fatal: false }).decode(body)
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(body)
  }
}

/** Follows the page and its redirects with every check. Returns the final address and response. */
export async function fetchPage(start: URL, network: PreviewNetwork, signal: AbortSignal, maxBytes: number): Promise<{ url: URL; response: FetchResponse }> {
  let url = start
  for (let hop = 0; ; hop++) {
    checkTarget(url)
    const addresses = await network.resolve(url.hostname)
    if (signal.aborted) throw new Timeout()
    if (addresses.length === 0) throw new Error('no address')
    if (!addresses.every((a) => isPublicAddress(a.address, a.family))) throw new Blocked()
    const address = addresses[0] as ResolvedAddress
    const response = await network.request({
      url,
      address,
      signal,
      maxBytes,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        'Accept-Language': 'en',
        'Accept-Encoding': 'gzip, deflate, br',
      },
    })
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.location
      if (!location || hop >= MAX_REDIRECTS) throw new Error('too many redirects')
      try {
        url = new URL(location, url)
      } catch {
        throw new Blocked()
      }
      continue
    }
    return { url, response }
  }
}

/** Reads the page at `link` and returns what the app's lookup would. Never throws. */
export async function lookup(link: string, network: PreviewNetwork, timeoutMs: number, maxBytes: number): Promise<LinkPreviewResult> {
  const cleaned = previewRequestUrl(link)
  if (!cleaned) return { kind: 'invalid-url' }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const deadline = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(new Timeout()), { once: true }))
    deadline.catch(() => undefined)
    const work = fetchPage(new URL(cleaned), network, controller.signal, maxBytes)
    work.catch(() => undefined)
    const { url, response } = await Promise.race([work, deadline])
    if (response.status === 429) return { kind: 'failed', reason: 'rate-limited' }
    if (response.status >= 500) return { kind: 'failed', reason: 'service-error' }
    if (response.status < 200 || response.status >= 300) return { kind: 'nothing-found' }
    const type = response.headers['content-type'] ?? ''
    if (!HTML_TYPES.test(type.trim())) return { kind: 'nothing-found' }
    const patch = metadataFromHtml(decode(response.body, type), url.href, parseHtmlLite)
    return patch ? { kind: 'found', patch } : { kind: 'nothing-found' }
  } catch (e) {
    if (e instanceof Blocked) return { kind: 'invalid-url' }
    if (e instanceof Timeout || controller.signal.aborted) return { kind: 'failed', reason: 'timeout' }
    return { kind: 'failed', reason: 'network' }
  } finally {
    clearTimeout(timer)
  }
}

async function readBody(request: Request): Promise<string | undefined> {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > MAX_REQUEST_BYTES) return undefined
  const text = await request.text()
  return text.length > MAX_REQUEST_BYTES ? undefined : text
}

/** The handler for every method. */
export function createPreviewHandler(options: PreviewOptions): (request: Request) => Promise<Response> {
  const now = options.now ?? Date.now
  return async (request) => {
    // A site without an owner has no preview function at all.
    if (!options.owner) return json(404, { error: 'not-found' })
    // A plain GET says the function is here, so the app can offer it (nothing else is revealed).
    if (request.method === 'GET' || request.method === 'HEAD') return json(200, { service: PREVIEW_SERVICE, v: 1 })
    if (request.method !== 'POST') return json(405, { error: 'method' }, { Allow: 'GET, POST' })
    if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) return json(415, { error: 'type' })
    const body = await readBody(request)
    if (body === undefined) return json(413, { error: 'too-large' })
    const auth = verifyPreviewAuth(request.headers.get('authorization'), { ownerPubkey: options.owner, url: request.url, method: 'POST', body, nowMs: now() })
    if (!auth.ok) return json(auth.reason === 'not-owner' ? 403 : 401, { error: auth.reason })
    let link: unknown
    try {
      link = (JSON.parse(body) as { url?: unknown }).url
    } catch {
      return json(400, { error: 'body' })
    }
    if (typeof link !== 'string') return json(400, { error: 'body' })
    const result = await lookup(link, options.network, options.timeoutMs ?? PAGE_TIMEOUT_MS, options.maxBytes ?? PAGE_MAX_BYTES)
    return json(200, result)
  }
}
