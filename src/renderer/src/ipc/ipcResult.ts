/**
 * Reading the success flag an IPC handler answers with.
 */
import type { IpcErrorResult } from '../../../shared/ipcTypes'

/**
 * Whether the main process refused. Only an explicit `success: false` counts, so a handler that
 * resolves nothing is read as having worked.
 */
export function wasRefused(result: unknown): result is { error?: string } {
  return (
    typeof result === 'object' &&
    result !== null &&
    (result as { success?: unknown }).success === false
  )
}

/** The restart failure a save answered with beside its success, if any. */
export function restartErrorOf(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null || !('restartError' in result)) {
    return undefined
  }
  return typeof result.restartError === 'string' ? result.restartError : undefined
}

/** What a page shows when a save landed and the controller restart after it failed. */
export function restartFailureMessage(restartError: string): string {
  return `Saved, but the lights did not restart. ${restartError}`
}

/** Whether a channel answered that the user dismissed its file dialog. */
export function wasCancelled(result: unknown): boolean {
  return wasRefused(result) && (result as { cancelled?: unknown }).cancelled === true
}

/**
 * The value a channel answers with, or a throw when it answered with a failure.
 *
 * A channel whose payload has no room for an error arm still has to say when it could not produce
 * one. Callers written against a value get that value or an exception, which is what a try around
 * the call already expects, and the failure carries the main process's own message.
 */
export function orThrow<T>(result: T | IpcErrorResult): T {
  if (wasRefused(result)) {
    throw new Error(result.error ?? 'The main process refused without saying why')
  }
  return result as T
}
