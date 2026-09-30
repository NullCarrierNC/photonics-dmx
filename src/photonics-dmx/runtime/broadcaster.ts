/**
 * Host-injected channel emit for renderer updates. Keeps domain code free of Electron / main IPC.
 */
export interface RuntimeBroadcaster {
  emit(channel: string, payload: unknown): void
  /**
   * Whether anything receives `channel` right now, so an emitter can skip building a message
   * nobody reads. Absent means always.
   */
  wants?(channel: string): boolean
}

/** Test / headless stubs where no renderer exists. */
export function noopRuntimeBroadcaster(): RuntimeBroadcaster {
  return {
    emit: () => {},
  }
}
