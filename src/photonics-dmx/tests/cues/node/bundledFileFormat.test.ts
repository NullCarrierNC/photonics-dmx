/**
 * Every bundled cue and effect file carries the file format version this build writes, so a seeded
 * copy loads with nothing to bring forward.
 */

import { describe, expect, it } from '@jest/globals'
import * as fs from 'fs'
import * as path from 'path'
import { NODE_FILE_VERSION } from '../../../cues/types/nodeCueTypes'

const NODE_DATA = path.resolve(__dirname, '../../../../../resources/defaults/node-data')

const bundledFiles = (): string[] =>
  fs
    .readdirSync(NODE_DATA, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => path.join(entry.parentPath, entry.name))

describe('bundled file format version', () => {
  const files = bundledFiles()

  it('finds bundled files to check', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  for (const file of files) {
    it(`${path.relative(NODE_DATA, file)} is at format ${NODE_FILE_VERSION}`, () => {
      const parsed: { version?: unknown } = JSON.parse(fs.readFileSync(file, 'utf8'))
      expect(parsed.version).toBe(NODE_FILE_VERSION)
    })
  }
})
