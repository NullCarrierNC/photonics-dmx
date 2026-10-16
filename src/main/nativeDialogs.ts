/**
 * Tracks the native dialogs the app has open. A dialog takes focus from every Photonics window
 * while it is up, yet the app is still the one in use, so focus-gated shortcuts read this too.
 */

let openCount = 0
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of [...listeners]) listener()
}

/** True while any dialog shown through `withNativeDialog` is up. */
export function isNativeDialogOpen(): boolean {
  return openCount > 0
}

/** Runs `listener` whenever a dialog opens or closes. Returns the unsubscribe. */
export function onNativeDialogChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Shows a native dialog, counting it as open from the call until it settles. */
export async function withNativeDialog<T>(show: () => Promise<T>): Promise<T> {
  openCount++
  notify()
  try {
    return await show()
  } finally {
    openCount--
    notify()
  }
}
