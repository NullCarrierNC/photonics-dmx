/**
 * The result shape and the string and number checks every payload validator is built from, shared
 * by main's IPC validators and the prefs load repair.
 */

import * as net from 'net'

/**
 * Renderer-supplied IPC payloads MUST be treated as `unknown`. Validators return a
 * `ValidationResult<T>` whose success value is assignable to the corresponding
 * `IpcInvokeMap[Channel]['request']` for the channel that uses them. When you change a request type
 * in `ipcTypes.ts`, update the matching validator's return type so the contract stays narrow.
 */
export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string }

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * A finite number from `min` to `max`. With `integer`, the number is rounded to the nearest whole
 * one first, and the rounded number is held to the range and returned.
 */
export function validateNumberInRange(
  value: unknown,
  min: number,
  max: number,
  fieldName: string,
  options: { integer?: boolean } = {},
): ValidationResult<number> {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, error: `${fieldName} must be a number` }
  }
  const num = options.integer ? Math.round(value) : value
  if (num < min || num > max) {
    return { ok: false, error: `${fieldName} must be between ${min} and ${max}` }
  }
  return { ok: true, value: num }
}

/** An IP address or a DNS-style hostname, trimmed. */
export function validateHost(value: unknown): ValidationResult<string> {
  if (!isNonEmptyString(value)) {
    return { ok: false, error: 'Host must be a non-empty string' }
  }

  const host = value.trim()
  if (net.isIP(host) !== 0) {
    return { ok: true, value: host }
  }

  // Allow DNS-style hostnames only.
  const hostnameRegex = /^(?=.{1,253}$)(?!-)(?:[a-zA-Z0-9-]{1,63}\.)*[a-zA-Z0-9-]{1,63}$/
  if (!hostnameRegex.test(host)) {
    return { ok: false, error: 'Host must be a valid IP address or hostname' }
  }

  return { ok: true, value: host }
}
