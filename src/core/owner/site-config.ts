// Where a deployed Hippo site learns its owner (PROTOCOL.md section 13.1, README "Make this site
// yours"), checked at build time by vite.config.ts and at run time by the link preview function:
//
// 1. The environment variable HIPPO_OWNER (for example set in Vercel's project settings).
// 2. Otherwise the file hippo.config.json at the root of a copy of the repository:
//      { "owner": "hippo1...", "android": { "package": "...", "certSha256": "..." } }
//    The original repository never contains this file; the copy updater keeps a copy's own.
//
// A malformed value stops the build with one plain sentence, so a typo never deploys a site that
// quietly has no owner. Pure: the caller reads the file.

import { normalizeOwnerId } from './owner-id.ts'

export const SITE_CONFIG_FILE = 'hippo.config.json'
const MAX_FILE_CHARS = 4096
const PACKAGE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/

export class SiteConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SiteConfigError'
  }
}

export interface SiteConfig {
  /** The owner id, in its written form (hippo1...). */
  owner?: string
  /** The Android app the site vouches for (Digital Asset Links). */
  android?: { package: string; certSha256: string }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Reads hippo.config.json. Throws SiteConfigError with a plain sentence when anything is wrong. */
export function parseSiteConfig(text: string): SiteConfig {
  if (text.length > MAX_FILE_CHARS) throw new SiteConfigError(`${SITE_CONFIG_FILE} is too large. It should hold only "owner" and, if you use it, "android".`)
  let v: unknown
  try {
    v = JSON.parse(text)
  } catch (e) {
    throw new SiteConfigError(`${SITE_CONFIG_FILE} is not valid JSON (${e instanceof Error ? e.message : 'parse error'}). It should look like {"owner": "hippo1..."}.`)
  }
  if (!isPlainObject(v)) throw new SiteConfigError(`${SITE_CONFIG_FILE} must be an object, like {"owner": "hippo1..."}.`)
  for (const key of Object.keys(v)) {
    if (key !== 'owner' && key !== 'android') throw new SiteConfigError(`${SITE_CONFIG_FILE} has a setting Hippo does not know: "${key.slice(0, 40)}". Only "owner" and "android" are allowed.`)
  }
  const out: SiteConfig = {}
  if (v.owner !== undefined) {
    const owner = normalizeOwnerId(v.owner)
    if (!owner) throw new SiteConfigError(`${SITE_CONFIG_FILE}: "owner" is not a valid owner id. Copy it again from Settings, "Make this site mine", in your Hippo.`)
    out.owner = owner
  }
  if (v.android !== undefined) {
    const a = v.android
    if (!isPlainObject(a) || typeof a.package !== 'string' || typeof a.certSha256 !== 'string') {
      throw new SiteConfigError(`${SITE_CONFIG_FILE}: "android" needs both "package" and "certSha256", as text.`)
    }
    for (const key of Object.keys(a)) {
      if (key !== 'package' && key !== 'certSha256') throw new SiteConfigError(`${SITE_CONFIG_FILE}: "android" has a setting Hippo does not know: "${key.slice(0, 40)}".`)
    }
    if (!PACKAGE.test(a.package.trim())) throw new SiteConfigError(`${SITE_CONFIG_FILE}: "android.package" is not an Android package name.`)
    if (!/^[0-9a-fA-F]{64}$/.test(a.certSha256.trim().replace(/:/g, ''))) {
      throw new SiteConfigError(`${SITE_CONFIG_FILE}: "android.certSha256" must be the SHA-256 fingerprint of the app's signing certificate (32 bytes in hex).`)
    }
    out.android = { package: a.package.trim(), certSha256: a.certSha256.trim() }
  }
  return out
}

/**
 * The site's owner id: HIPPO_OWNER when set, else the file's. A HIPPO_OWNER that is set but not a
 * valid owner id throws, like a malformed file.
 */
export function resolveOwner(env: Record<string, string | undefined>, config: SiteConfig | undefined): string | undefined {
  const raw = env.HIPPO_OWNER?.trim()
  if (raw) {
    const owner = normalizeOwnerId(raw)
    if (!owner) throw new SiteConfigError('HIPPO_OWNER is not a valid owner id. Copy it again from Settings, "Make this site mine", in your Hippo.')
    return owner
  }
  return config?.owner
}
