import * as fs from 'fs'
import * as path from 'path'
import Ajv from 'ajv'
import { isPlainObject } from '../../../shared/plainObject'

/**
 * The prefs.json schema v0.7.0-alpha.7 checks each load against, from its configDataValidators
 * with the cue domains written out. That release sets a file it fails aside and writes defaults.
 */
const schema: Record<string, unknown> = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'v0.7.0-alpha.7-prefs-schema.json'), 'utf-8'),
)

const validate = new Ajv({ allErrors: true, allowUnionTypes: true, strict: false }).compile(schema)

/** What v0.7.0-alpha.7 refuses in a stored prefs.json's data, none when it loads it. */
export function alpha7PrefsErrors(data: unknown): string[] {
  if (validate(data)) return []
  return (validate.errors ?? []).map((e) => `prefs${e.instancePath} ${e.message ?? 'invalid'}`)
}

/**
 * The prefs.json v0.7.0-alpha.7 writes when it saves a file it loaded: its own version 6 on the
 * file, and the data as loaded, every key it does not know kept, with its changes merged in.
 */
export function alpha7SavedPrefs(
  data: unknown,
  changes: Record<string, unknown>,
): { version: number; data: Record<string, unknown> } {
  return { version: 6, data: { ...(isPlainObject(data) ? data : {}), ...changes } }
}
