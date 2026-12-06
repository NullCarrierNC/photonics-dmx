/** The size bound on the invoke channels that write what a page sends to disk. */
export const MAX_PERSISTED_PAYLOAD_SIZE = 5 * 1024 * 1024

/**
 * The size bound on a file an import picker reads, below the save bound by room for the save's own
 * fields, so a file an import admits can always be saved.
 */
export const MAX_IMPORT_BYTES = MAX_PERSISTED_PAYLOAD_SIZE - 64 * 1024

/** The bound as the refusal names it. */
export const MAX_PERSISTED_PAYLOAD_LABEL = `${MAX_PERSISTED_PAYLOAD_SIZE / (1024 * 1024)} MB`

/** Whether invoke arguments, written out as JSON, run over the bound. */
export function exceedsPersistedPayload(args: unknown[]): boolean {
  return JSON.stringify(args).length > MAX_PERSISTED_PAYLOAD_SIZE
}
