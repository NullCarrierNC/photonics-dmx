import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals'
import { readImportFile } from '../../ipc/importFile'
import {
  exceedsPersistedPayload,
  MAX_IMPORT_BYTES,
  MAX_PERSISTED_PAYLOAD_SIZE,
} from '../../ipc/persistedPayload'

/** A cue file whose compact JSON runs to exactly `bytes` bytes. */
function compactCueFile(bytes: number): string {
  const head = '{"version":2,"group":{"id":"big","name":"Big"},"cues":[],"notes":"'
  const tail = '"}'
  return `${head}${'x'.repeat(bytes - head.length - tail.length)}${tail}`
}

describe('readImportFile against the save bound', () => {
  let dir: string
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-bound-'))
  })
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('admits only files whose save stays inside the save bound', async () => {
    const admitted: number[] = []
    for (const bytes of [MAX_IMPORT_BYTES, MAX_PERSISTED_PAYLOAD_SIZE]) {
      const file = path.join(dir, `cues-${bytes}.json`)
      fs.writeFileSync(file, compactCueFile(bytes))
      const imported = await readImportFile(file, 'a cue file')
      if (!imported.ok) continue
      admitted.push(bytes)
      const save = {
        mode: 'yarg',
        filename: 'imported.json',
        content: imported.value,
        createOnly: true,
      }
      expect([bytes, exceedsPersistedPayload([save])]).toEqual([bytes, false])
    }

    expect(admitted).toEqual([MAX_IMPORT_BYTES])
  })
})
