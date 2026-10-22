import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from '@jest/globals'
import {
  validateAudioNodeCueFile,
  validateRb3NodeCueFile,
  validateYargNodeCueFile,
} from '../../../cues/node/schema/validation'

const BUNDLED_CUES = path.resolve(__dirname, '../../../../../resources/defaults/node-data/cues')

const bundled = (file: string): { cues: Array<Record<string, unknown>> } =>
  JSON.parse(fs.readFileSync(path.join(BUNDLED_CUES, file), 'utf-8'))

/** One bundled strobe cue as the only cue of a user file, saved as `changes` say. */
function userFile(file: string, cueId: string, changes: Record<string, unknown>) {
  const library = bundled(file)
  const cue = library.cues.find((candidate) => candidate.id === cueId)
  return { ...library, group: { id: 'user', name: 'User' }, cues: [{ ...cue, ...changes }] }
}

const warningsOf = (result: { valid: boolean; warnings?: string[] }): string[] =>
  result.valid ? result.warnings ?? [] : ['invalid']

const strobeGroupWarnings = (result: { valid: boolean; warnings?: string[] }): string[] =>
  warningsOf(result).filter((warning) => warning.includes('strobe group'))

describe('a cue naming the strobe group', () => {
  it('loads a look reading strobe-lights-array with a warning naming the cue', () => {
    const file = userFile('yarg/yarg-stagekit.json', 'cue-skv2-strobe-fast', {
      name: 'Frenzy Flash',
      cueType: 'Frenzy',
      style: 'primary',
    })

    expect(strobeGroupWarnings(validateYargNodeCueFile(file))).toEqual([
      "cue 'Frenzy Flash': config-data 'cue-skv2-strobe-fast-lights' names the strobe group, which only a strobe cue lights, so it lights nothing there.",
    ])
  })

  it('loads an audio look whose effect raisers name the group with a warning for each', () => {
    const file = userFile('audio/audio-stagekit.json', 'cue-sk-audio-strobe-fast', {
      name: 'Flash Look',
      cueTypeId: 'user-look',
      style: 'primary',
    })

    expect(strobeGroupWarnings(validateAudioNodeCueFile(file))).toHaveLength(2)
  })

  it('loads a motion cue aimed at the strobe group without one', () => {
    const library = bundled('yarg/yarg-motion-default.json')
    const sweep = JSON.parse(
      JSON.stringify(library.cues.find((cue) => cue.id === 'motion-cw-sync-slow')),
    )
    for (const action of sweep.nodes.actions) {
      action.target.groups = { source: 'literal', value: 'strobe' }
    }
    const file = { ...library, group: { id: 'user', name: 'User' }, cues: [sweep] }

    expect(strobeGroupWarnings(validateYargNodeCueFile(file))).toEqual([])
  })

  it.each([
    ['yarg/yarg-stagekit.json', validateYargNodeCueFile],
    ['rb3/rb3-stagekit.json', validateRb3NodeCueFile],
    ['audio/audio-stagekit.json', validateAudioNodeCueFile],
  ] as const)('loads the strobe cues of %s without one', (file, validate) => {
    expect(strobeGroupWarnings(validate(bundled(file)))).toEqual([])
  })
})
