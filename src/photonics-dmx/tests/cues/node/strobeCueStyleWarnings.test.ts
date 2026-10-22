import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from '@jest/globals'
import {
  validateRb3NodeCueFile,
  validateYargNodeCueFile,
} from '../../../cues/node/schema/validation'

const BUNDLED_CUES = path.resolve(__dirname, '../../../../../resources/defaults/node-data/cues')

const bundled = (file: string): { cues: Array<Record<string, unknown>> } =>
  JSON.parse(fs.readFileSync(path.join(BUNDLED_CUES, file), 'utf-8'))

const styleWarnings = (result: { valid: boolean; warnings?: string[] }): string[] =>
  (result.valid ? result.warnings ?? [] : ['invalid']).filter((warning) =>
    warning.includes('runs over the look'),
  )

describe('a strobe cue saved as a primary look', () => {
  it('loads with a warning naming the cue', () => {
    const library = bundled('yarg/yarg-stagekit.json')
    const strobe = library.cues.find((cue) => cue.cueType === 'Strobe_Fast')
    const file = {
      ...library,
      group: { id: 'user', name: 'User' },
      cues: [{ ...strobe, name: 'My Strobe', style: 'primary' }],
    }

    expect(styleWarnings(validateYargNodeCueFile(file))).toEqual([
      "cue 'My Strobe': a Strobe_Fast cue runs over the look, so it plays as a secondary cue.",
    ])
  })

  it.each([
    ['yarg/yarg-stagekit.json', validateYargNodeCueFile],
    ['rb3/rb3-stagekit.json', validateRb3NodeCueFile],
  ] as const)('loads the strobe cues of %s without one', (file, validate) => {
    expect(styleWarnings(validate(bundled(file)))).toEqual([])
  })
})
