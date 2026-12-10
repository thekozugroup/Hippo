export type HippoErrorCode =
  | 'invalid-link'
  | 'own-list'
  | 'not-found'
  | 'invalid-input'
  | 'invalid-import'
  /** An import was saved, but a step after it (updating lists) failed: data did change. */
  | 'import-incomplete'
  | 'unsupported-version'
  | 'not-published'
  | 'list-unpublished'
  | 'item-unavailable'
  | 'contributions-disabled'
  | 'not-my-claim'
  /** More than `LIMITS.ruleIds` wishes added by hand to a list with a rule. */
  | 'too-many-added'
  /** More than `LIMITS.ruleIds` wishes left out of a list with a rule (the wishlist included). */
  | 'too-many-left-out'

/** Typed error for every expected failure; the UI switches on `code`. */
export class HippoError extends Error {
  readonly code: HippoErrorCode
  constructor(code: HippoErrorCode, message: string) {
    super(message)
    this.name = 'HippoError'
    this.code = code
  }
}

export function isHippoError(e: unknown, code?: HippoErrorCode): e is HippoError {
  return e instanceof HippoError && (code === undefined || e.code === code)
}
