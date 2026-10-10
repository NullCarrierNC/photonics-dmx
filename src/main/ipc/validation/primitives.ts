/**
 * Shared building blocks every payload validator is composed from.
 */

import { isNonEmptyString, type ValidationResult } from '../../../shared/payloadValidation'

export type { ValidationResult } from '../../../shared/payloadValidation'
export {
  isNonEmptyString,
  validateHost,
  validateNumberInRange,
} from '../../../shared/payloadValidation'
export { isPlainObject } from '../../../shared/plainObject'

/**
 * Validates that `value` is one of the literal strings in `allowed`.
 * Accepts a `field` label for the error message.
 */
export function validateStringUnion<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): ValidationResult<T> {
  if (typeof value !== 'string') {
    return { ok: false, error: `${field} must be a string` }
  }
  if (!(allowed as readonly string[]).includes(value)) {
    return { ok: false, error: `${field} must be one of: ${allowed.join(', ')}` }
  }
  return { ok: true, value: value as T }
}

export function validateOptionalStringArray(
  value: unknown,
  fieldName: string,
): ValidationResult<string[]> {
  if (!Array.isArray(value)) {
    return { ok: false, error: `${fieldName} must be an array of strings` }
  }
  for (const entry of value) {
    if (!isNonEmptyString(entry)) {
      return { ok: false, error: `${fieldName} must contain only non-empty strings` }
    }
  }
  return { ok: true, value }
}

export function isStringArray(x: unknown): x is string[] {
  return Array.isArray(x) && x.every((e) => typeof e === 'string')
}
