import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from '@jest/globals'
import {
  CueType,
  STAR_POWER_CUE_TYPES,
  STROBE_CUE_TYPES,
  chopSpeed,
  cueTypeToStrobeSlot,
  isStarPowerCueType,
  isStrobeCueType,
  lightingCueMap,
  runsOverLook,
  startsLook,
  strobeCueTypeOf,
  strobeStateOf,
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

describe('isStarPowerCueType', () => {
  it('returns true for the star power cue only', () => {
    expect(STAR_POWER_CUE_TYPES).toEqual([CueType.StarPower])
    expect(isStarPowerCueType(CueType.StarPower)).toBe(true)
    expect(isStarPowerCueType(CueType.Stomp)).toBe(false)
    expect(isStarPowerCueType(CueType.Strobe_Fast)).toBe(false)
  })

  it('is no strobe, starts no look and has no wire value', () => {
    expect(isStrobeCueType(CueType.StarPower)).toBe(false)
    expect(startsLook(CueType.StarPower, true)).toBe(false)
    expect(startsLook(CueType.StarPower, false)).toBe(false)
    expect(Object.values(lightingCueMap)).not.toContain(CueType.StarPower)
  })
})

describe('runsOverLook', () => {
  it('holds for every strobe and for star power', () => {
    for (const type of [...STROBE_CUE_TYPES, CueType.StarPower]) {
      expect(runsOverLook(type)).toBe(true)
    }
    expect(runsOverLook(CueType.Stomp)).toBe(false)
    expect(runsOverLook(CueType.Default)).toBe(false)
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

describe('strobeCueTypeOf', () => {
  it('names the strobe cue of each speed', () => {
    expect(strobeCueTypeOf('Strobe_Slow')).toBe(CueType.Strobe_Slow)
    expect(strobeCueTypeOf('Strobe_Medium')).toBe(CueType.Strobe_Medium)
    expect(strobeCueTypeOf('Strobe_Fast')).toBe(CueType.Strobe_Fast)
    expect(strobeCueTypeOf('Strobe_Fastest')).toBe(CueType.Strobe_Fastest)
  })

  it('names Strobe_Off for off and for a state no speed has', () => {
    expect(strobeCueTypeOf('Strobe_Off')).toBe(CueType.Strobe_Off)
    expect(strobeCueTypeOf('Unknown')).toBe(CueType.Strobe_Off)
  })
})

describe('strobeStateOf', () => {
  it('gives each strobe speed cue its state', () => {
    for (const state of [
      'Strobe_Slow',
      'Strobe_Medium',
      'Strobe_Fast',
      'Strobe_Fastest',
    ] as const) {
      expect(strobeStateOf(strobeCueTypeOf(state))).toBe(state)
    }
  })

  it('gives Strobe_Off for Strobe_Off and non-strobe cues', () => {
    expect(strobeStateOf(CueType.Strobe_Off)).toBe('Strobe_Off')
    expect(strobeStateOf(CueType.Default)).toBe('Strobe_Off')
  })
})

describe('audioCueTypeToStrobeSlot', () => {
  it('maps each Stage Kit Audio strobe to the speed it names', () => {
    expect(audioCueTypeToStrobeSlot('audio-sk-strobe-slow')).toBe('slow')
    expect(audioCueTypeToStrobeSlot('audio-sk-strobe-medium')).toBe('medium')
    expect(audioCueTypeToStrobeSlot('audio-sk-strobe-fast')).toBe('fast')
    expect(audioCueTypeToStrobeSlot('audio-sk-strobe-fastest')).toBe('fastest')
  })

  it('holds any other audio strobe as a flash that chops no channel', () => {
    expect(audioCueTypeToStrobeSlot('my-audio-strobe')).toBe('flash')
    expect(chopSpeed(audioCueTypeToStrobeSlot('my-audio-strobe'))).toBeNull()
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
