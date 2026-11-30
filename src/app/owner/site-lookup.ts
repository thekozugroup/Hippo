// Link lookup on the website through the site's own function (/api/preview on Vercel, PROTOCOL.md
// section 13.4), for the site's owner. The request is signed with the site key; the function reads
// the shop page with the same code as the app and returns its name, picture and price. Nothing goes
// to a third party: the shop sees a request from Vercel, and Vercel sees the link.
//
// A site without the function (GitHub Pages, any static host) answers the probe with something
// else, and the website then offers the opt-in Microlink lookup as before. Everything the function
// returns is checked again here like any other input.

import type { HippoDb } from '../../core/db/schema.ts'
import { isKnownCurrency, LIMITS, type LinkPreviewPatch, type LinkPreviewResult } from '../../core/index.ts'
import { previewAuthHeader } from '../../core/owner/request-auth.ts'
import { SITE_LOOKUP_SETTING_KEY } from '../../core/owner/owner-state.ts'
import { getSiteKey } from '../../core/owner/site-key.ts'
import { cleanImageUrl, cleanTitle, previewRequestUrl } from '../../core/services/link-preview.ts'

export const PREVIEW_PATH = '/api/preview'
const PROBE_TIMEOUT_MS = 4000
const LOOKUP_TIMEOUT_MS = 12_000
const MAX_RESPONSE_CHARS = 64 * 1024

/** The function's address on this page's host. */
export function previewEndpoint(origin: string = window.location.origin): string {
  return new URL(PREVIEW_PATH, origin).href
}

let probe: Promise<boolean> | undefined

/** Does this site have the link preview function (and an owner)? Asked once per page. Never throws. */
export function siteHasPreview(fetchFn: typeof fetch = globalThis.fetch): Promise<boolean> {
  probe ??= (async () => {
    if (typeof fetchFn !== 'function') return false
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
    try {
      const res = await fetchFn(previewEndpoint(), { method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: controller.signal })
      if (res.status !== 200) return false
      const text = await res.text()
      if (text.length > 1024) return false
      const body = JSON.parse(text) as { service?: unknown; v?: unknown }
      return body.service === 'hippo-preview' && body.v === 1
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  })()
  return probe
}

/** For tests: ask again. */
export function resetSitePreviewProbe(): void {
  probe = undefined
}

export async function getSiteLookupEnabled(db: HippoDb): Promise<boolean> {
  try {
    return (await db.settings.get(SITE_LOOKUP_SETTING_KEY))?.value !== false
  } catch {
    return true
  }
}

export async function setSiteLookupEnabled(db: HippoDb, on: boolean): Promise<void> {
  if (on) await db.settings.delete(SITE_LOOKUP_SETTING_KEY)
  else await db.settings.put({ key: SITE_LOOKUP_SETTING_KEY, value: false })
}

/** The function's answer, checked again: only known kinds, only valid fields. */
export function parseSiteAnswer(value: unknown): LinkPreviewResult {
  if (typeof value !== 'object' || value === null) return { kind: 'failed', reason: 'bad-response' }
  const o = value as Record<string, unknown>
  if (o.kind === 'nothing-found' || o.kind === 'invalid-url') return { kind: o.kind }
  if (o.kind === 'failed') {
    const r = o.reason
    return { kind: 'failed', reason: r === 'timeout' || r === 'rate-limited' || r === 'service-error' || r === 'network' ? r : 'bad-response' }
  }
  if (o.kind !== 'found' || typeof o.patch !== 'object' || o.patch === null) return { kind: 'failed', reason: 'bad-response' }
  const p = o.patch as Record<string, unknown>
  const patch: LinkPreviewPatch = {}
  const title = cleanTitle(p.title)
  if (title) patch.title = title
  const imageUrl = cleanImageUrl(p.imageUrl)
  if (imageUrl) patch.imageUrl = imageUrl
  const price = p.price as { amount?: unknown; currency?: unknown } | undefined
  if (price && typeof price.amount === 'number' && Number.isSafeInteger(price.amount) && price.amount > 0 && price.amount <= LIMITS.amount && typeof price.currency === 'string' && isKnownCurrency(price.currency)) {
    patch.price = { amount: price.amount, currency: price.currency }
  }
  return Object.keys(patch).length > 0 ? { kind: 'found', patch } : { kind: 'nothing-found' }
}

/** Looks up a link through the site's function, signed with this device's site key. Never throws. */
export async function lookupViaSite(url: string, deps: { db: HippoDb; now: () => number; signal?: AbortSignal; fetch?: typeof fetch }): Promise<LinkPreviewResult> {
  const doFetch = deps.fetch ?? globalThis.fetch
  let timedOut = false
  try {
    if (deps.signal?.aborted) return { kind: 'cancelled' }
    if (!(await getSiteLookupEnabled(deps.db))) return { kind: 'disabled' }
    const site = await getSiteKey(deps.db)
    if (!site) return { kind: 'disabled' }
    const cleaned = previewRequestUrl(url)
    if (!cleaned) return { kind: 'invalid-url' }
    const endpoint = previewEndpoint()
    const body = JSON.stringify({ url: cleaned })
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    deps.signal?.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, LOOKUP_TIMEOUT_MS)
    try {
      const res = await doFetch(endpoint, {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: previewAuthHeader(site.secretKey, { url: endpoint, method: 'POST', body }, deps.now()) },
        body,
      })
      if (res.status === 429) return { kind: 'failed', reason: 'rate-limited' }
      if (!res.ok) return { kind: 'failed', reason: 'service-error' }
      const text = await res.text()
      if (text.length > MAX_RESPONSE_CHARS) return { kind: 'failed', reason: 'bad-response' }
      return parseSiteAnswer(JSON.parse(text))
    } finally {
      clearTimeout(timer)
      deps.signal?.removeEventListener('abort', onAbort)
    }
  } catch {
    if (deps.signal?.aborted) return { kind: 'cancelled' }
    return { kind: 'failed', reason: timedOut ? 'timeout' : 'network' }
  }
}
