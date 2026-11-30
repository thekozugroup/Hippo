// The WebAuthn side of owner passkeys (PROTOCOL.md section 13.3, PRD FR-33). A passkey is made for
// the site's host (rp.id), discoverable and user-verified, with the PRF extension; Hippo only ever
// keeps the PRF output for its fixed salt, from which the locker keys derive (core/owner/locker.ts).
//
// PRF support varies: some authenticators report `prf.enabled` when the passkey is made and return
// results only when it is used, some return results at once, and some have no PRF at all. So after
// making a passkey without results, Hippo uses it once to ask; with no PRF either way it says so
// plainly, keeps nothing, and asks the browser to forget the new passkey where it can
// (PublicKeyCredential.signalUnknownCredential, Chrome 132 and later).

import { base64UrlDecode, base64UrlEncode, bytesToHex, randomBytes } from '../../core/crypto/bytes.ts'
import { PRF_SALT } from '../../core/owner/locker.ts'

export type PasskeyFailure =
  /** This browser has no passkeys (no WebAuthn, or not a secure page). */
  | 'unsupported'
  /** The passkey provider has no PRF, so a passkey cannot unlock Hippo. Nothing was kept. */
  | 'no-prf'
  /** The person closed the prompt, or it timed out. */
  | 'cancelled'
  /** A passkey for this site already exists in this provider (create only). */
  | 'exists'
  | 'failed'

export class PasskeyError extends Error {
  readonly reason: PasskeyFailure
  constructor(reason: PasskeyFailure) {
    super(reason)
    this.name = 'PasskeyError'
    this.reason = reason
  }
}

export interface PasskeyOutput {
  /** The credential id, base64url. */
  credentialId: string
  /** The PRF output for Hippo's salt, 32 bytes hex. */
  prf: string
}

interface PrfResults {
  enabled?: boolean
  results?: { first?: ArrayBuffer | ArrayBufferView }
}

function prfOf(cred: PublicKeyCredential): PrfResults | undefined {
  try {
    return (cred.getClientExtensionResults() as { prf?: PrfResults }).prf
  } catch {
    return undefined
  }
}

function toBytes(v: ArrayBuffer | ArrayBufferView): Uint8Array {
  return v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
}

function firstOf(prf: PrfResults | undefined): string | undefined {
  const first = prf?.results?.first
  if (!first) return undefined
  const bytes = toBytes(first)
  return bytes.length === 32 ? bytesToHex(bytes) : undefined
}

function mapError(e: unknown): PasskeyError {
  if (e instanceof PasskeyError) return e
  const name = e instanceof DOMException ? e.name : ''
  if (name === 'NotAllowedError' || name === 'AbortError') return new PasskeyError('cancelled')
  if (name === 'InvalidStateError') return new PasskeyError('exists')
  if (name === 'NotSupportedError' || name === 'SecurityError') return new PasskeyError('unsupported')
  return new PasskeyError('failed')
}

/** Whether this page can use passkeys at all (it says nothing about PRF, which only a passkey can answer). */
export function passkeysAvailable(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && typeof window.PublicKeyCredential === 'function' && typeof navigator.credentials?.create === 'function'
}

const salt = (): BufferSource => PRF_SALT.slice().buffer

async function forget(rpId: string, credentialId: string): Promise<void> {
  const signal = (PublicKeyCredential as unknown as { signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void> }).signalUnknownCredential
  if (typeof signal !== 'function') return
  try {
    await signal.call(PublicKeyCredential, { rpId, credentialId })
  } catch {
    // Best effort only.
  }
}

/** Uses a passkey (one the person picks, or `credentialId`) and returns its PRF output. */
export async function getPasskeyPrf(rpId: string, credentialId?: string): Promise<PasskeyOutput> {
  if (!passkeysAvailable()) throw new PasskeyError('unsupported')
  let cred: PublicKeyCredential
  try {
    const got = await navigator.credentials.get({
      publicKey: {
        rpId,
        challenge: randomBytes(32).slice().buffer,
        userVerification: 'required',
        timeout: 120_000,
        ...(credentialId ? { allowCredentials: [{ type: 'public-key', id: base64UrlDecode(credentialId).slice().buffer }] } : {}),
        extensions: { prf: { eval: { first: salt() } } } as AuthenticationExtensionsClientInputs,
      },
    })
    if (!(got instanceof PublicKeyCredential)) throw new PasskeyError('failed')
    cred = got
  } catch (e) {
    throw mapError(e)
  }
  const prf = firstOf(prfOf(cred))
  if (!prf) throw new PasskeyError('no-prf')
  return { credentialId: base64UrlEncode(new Uint8Array(cred.rawId)), prf }
}

/**
 * Makes a passkey for the site and returns its PRF output. When the provider reports PRF only on
 * use, the new passkey is used once to get it. Without PRF, throws `no-prf` and keeps nothing.
 */
export async function createPasskey(rpId: string, label: string): Promise<PasskeyOutput> {
  if (!passkeysAvailable()) throw new PasskeyError('unsupported')
  let cred: PublicKeyCredential
  try {
    const made = await navigator.credentials.create({
      publicKey: {
        rp: { id: rpId, name: 'Hippo' },
        // A random user handle for every passkey, so a provider never replaces one Hippo passkey with
        // another; the name says which site and which passkey it is.
        user: { id: randomBytes(16).slice().buffer, name: `Hippo owner (${label})`, displayName: `Hippo owner (${label})` },
        challenge: randomBytes(32).slice().buffer,
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
        timeout: 120_000,
        attestation: 'none',
        extensions: { prf: { eval: { first: salt() } } } as AuthenticationExtensionsClientInputs,
      },
    })
    if (!(made instanceof PublicKeyCredential)) throw new PasskeyError('failed')
    cred = made
  } catch (e) {
    throw mapError(e)
  }
  const credentialId = base64UrlEncode(new Uint8Array(cred.rawId))
  const prf = prfOf(cred)
  const now = firstOf(prf)
  if (now) return { credentialId, prf: now }
  if (prf?.enabled === false) {
    await forget(rpId, credentialId)
    throw new PasskeyError('no-prf')
  }
  // Enabled, or not reported: ask the new passkey once.
  try {
    return await getPasskeyPrf(rpId, credentialId)
  } catch (e) {
    if (e instanceof PasskeyError && e.reason === 'no-prf') await forget(rpId, credentialId)
    throw e
  }
}

/** One plain sentence per failure. */
export function passkeyErrorText(reason: PasskeyFailure): string {
  switch (reason) {
    case 'unsupported':
      return 'This browser cannot use passkeys here. Use a current version of Chrome, Edge, Safari or Firefox, or sign in with your recovery code.'
    case 'no-prf':
      return 'This passkey provider cannot unlock Hippo: it does not support the passkey feature Hippo needs (PRF). Nothing was saved. Try Google Password Manager, iCloud Keychain or a recent security key.'
    case 'cancelled':
      return 'The passkey prompt was closed. Nothing changed.'
    case 'exists':
      return 'This passkey provider already has a Hippo passkey for this device. Use it, or remove it there first.'
    case 'failed':
      return 'The passkey did not work. Please try again.'
  }
}
