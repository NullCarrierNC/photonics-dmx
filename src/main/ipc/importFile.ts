import * as fs from 'fs/promises'
import type { ValidationResult } from '../../shared/payloadValidation'
import { parseStoredJson } from '../../shared/storedJson'

/** The cap every import picker shares, far above any real export, which runs to kilobytes. */
const MAX_IMPORT_BYTES = 5 * 1024 * 1024

/**
 * Reads a file the user picked to import and parses it as JSON, refusing one over the cap unread.
 * `kind` names what the file should be, such as "a rig export".
 */
export async function readImportFile(
  sourcePath: string,
  kind: string,
): Promise<ValidationResult<unknown>> {
  if ((await fs.stat(sourcePath)).size > MAX_IMPORT_BYTES) {
    return { ok: false, error: `That file is too large to be ${kind}.` }
  }
  const raw = await fs.readFile(sourcePath, 'utf-8')
  try {
    return { ok: true, value: parseStoredJson(raw) }
  } catch {
    return { ok: false, error: 'That file is not valid JSON.' }
  }
}
