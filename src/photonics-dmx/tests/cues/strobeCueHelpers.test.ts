import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from '@jest/globals'
import {
  CueType,
  STROBE_CUE_TYPES,
  cueTypeToStrobeSlot,
  isStrobeCueType,
} from '../../cues/types/cueTypes'
import { audioCueTypeToStrobeSlot, audioStrobePeriodMs } from '../../cues/types/audioCueTypes'

describe('isStrobeCueType', () => {
  it('returns true for every strobe variant including Strobe_Off', () => {
    for (const type of STROBE_CUE_TYPES) {
      expect(isStrobeCueType(type)).toBe(true)
    }
  })

  it('returns false for non-strobe cues', () => {
    expect(isStrobeCueType(CueType.Default)).toBe(false)
    expect(isStrobeCueType(CueType.Frenzy)).toBe(false)
    expect(isStrobeCueType(CueType.NoCue)).toBe(false)
  })
})

describe('cueTypeToStrobeSlot', () => {
  it('maps each strobe speed cue to its slot', () => {
    expect(cueTypeToStrobeSlot(CueType.Strobe_Slow)).toBe('slow')
    expect(cueTypeToStrobeSlot(CueType.Strobe_Medium)).toBe('medium')
    expect(cueTypeToStrobeSlot(CueType.Strobe_Fast)).toBe('fast')
    expect(cueTypeToStrobeSlot(CueType.Strobe_Fastest)).toBe('fastest')
  })

  it('returns null for Strobe_Off and non-strobe cues', () => {
    expect(cueTypeToStrobeSlot(CueType.Strobe_Off)).toBeNull()
    expect(cueTypeToStrobeSlot(CueType.Default)).toBeNull()
  })
})

describe('audioCueTypeToStrobeSlot', () => {
  it('maps each Stage Kit Audio strobe to the speed it names', () => {
    expect(audioCueTypeToStrobeSlot('audio-sk-strobe-slow')).toBe('slow')
    expect(audioCueTypeToStrobeSlot('audio-sk-strobe-medium')).toBe('medium')
    expect(audioCueTypeToStrobeSlot('audio-sk-strobe-fast')).toBe('fast')
    expect(audioCueTypeToStrobeSlot('audio-sk-strobe-fastest')).toBe('fastest')
  })

  it('runs any other audio strobe at medium', () => {
    expect(audioCueTypeToStrobeSlot('my-audio-strobe')).toBe('medium')
  })
})

interface BundledStrobe {
  cueTypeId: string
  style?: string
  nodes: {
    logic: Array<{ id: string; value?: { value?: unknown } }>
    effectRaisers: Array<{ parameterValues: { fadeInMs: { value?: unknown } } }>
  }
}

describe('audioStrobePeriodMs', () => {
  it("matches each Stage Kit Audio strobe's fade-in, hold and fade-out", () => {
    const library: { cues: BundledStrobe[] } = JSON.parse(
      fs.readFileSync(
        path.join(
          __dirname,
          '../../../../resources/defaults/node-data/cues/audio/audio-stagekit.json',
        ),
        'utf-8',
      ),
    )
    const strobes = library.cues.filter((cue) => cue.style === 'strobe')
    const literal = (cue: BundledStrobe, suffix: string): unknown =>
      cue.nodes.logic.find((node) => node.id.endsWith(suffix))?.value?.value

    const periods = strobes.map((cue) => [
      cue.cueTypeId,
      Number(cue.nodes.effectRaisers[0].parameterValues.fadeInMs.value) +
        Number(literal(cue, '-hold')) +
        Number(literal(cue, '-fade')),
    ])

    expect(periods).toHaveLength(4)
    expect(periods).toEqual(
      strobes.map((cue) => [cue.cueTypeId, audioStrobePeriodMs(cue.cueTypeId)]),
    )
  })

  it('gives any other audio strobe the medium period', () => {
    expect(audioStrobePeriodMs('my-audio-strobe')).toBe(
      audioStrobePeriodMs('audio-sk-strobe-medium'),
    )
  })
})
