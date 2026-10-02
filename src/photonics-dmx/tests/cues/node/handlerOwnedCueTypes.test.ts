import { describe, expect, it } from '@jest/globals'
import {
  validateRb3NodeCueFile,
  validateYargNodeCueFile,
} from '../../../cues/node/schema/validation'

const cueFile = (mode: 'yarg' | 'rb3', cueType: string) => ({
  version: 1,
  mode,
  group: { id: 'g', name: 'g' },
  cues: [
    {
      id: 'c',
      name: 'Blackout look',
      kind: 'lighting',
      cueType,
      style: 'primary',
      nodes: { events: [{ id: 'E', type: 'event', eventType: 'cue-started' }], actions: [] },
      connections: [],
    },
  ],
})

const warningsOf = (result: { valid: boolean; warnings?: string[] }): string[] =>
  result.valid ? result.warnings ?? [] : ['invalid']

describe('a lighting cue keyed to a cue type the handler plays itself', () => {
  it.each(['Blackout_Fast', 'Blackout_Slow', 'Blackout_Spotlight', 'Keyframe_Next'])(
    'loads %s with a warning',
    (cueType) => {
      expect(warningsOf(validateYargNodeCueFile(cueFile('yarg', cueType)))).toEqual([
        `cue 'Blackout look': the cue handler plays ${cueType} itself, so this cue never runs.`,
      ])
    },
  )

  it('loads a chart cue without one', () => {
    expect(warningsOf(validateYargNodeCueFile(cueFile('yarg', 'Verse')))).toEqual([])
    expect(warningsOf(validateRb3NodeCueFile(cueFile('rb3', 'RB3')))).toEqual([])
  })
})
