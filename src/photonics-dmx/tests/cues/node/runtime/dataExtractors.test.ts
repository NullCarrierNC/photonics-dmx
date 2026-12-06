/**
 * Tests for dataExtractors: YARG cue data properties and extractConfigDataValue.
 */

import { extractConfigDataValue } from '../../../../cues/node/runtime/dataExtractors'
import { UnknownValueWarnings } from '../../../../cues/node/runtime/valueResolver'
import { extractNetCueDataValue } from '../../../../cues/domains/net'
import { extractAudioCueDataValue } from '../../../../cues/domains/audio'
import type { AudioCueData } from '../../../../cues/types/audioCueTypes'
import type { CueData } from '../../../../cues/types/cueTypes'
import { DEFAULT_AUDIO_CONFIG } from '../../../../listeners/Audio/AudioConfig'
import { DmxLightManager } from '../../../../controllers/DmxLightManager'
import type { TrackedLight } from '../../../../types'
import { monotonicNowMs } from '../../../../../shared/time'
import { createMockLightingConfig, rgbLight } from '../../../helpers/testFixtures'
import { ConfigStrobeType } from '../../../../types'
import { resetLogConfiguration, setLogSink, type LogEntry } from '../../../../../shared/logger'

function minimalCueData(overrides?: Partial<CueData>): CueData {
  return {
    datagramVersion: 1,
    platform: 'Unknown',
    currentScene: 'Gameplay',
    pauseState: 'Unpaused',
    venueSize: 'Small',
    beatsPerMinute: 120,
    songSection: 'Verse',
    guitarNotes: [],
    bassNotes: [],
    drumNotes: [],
    keysNotes: [],
    vocalNote: 0,
    harmony0Note: 0,
    harmony1Note: 0,
    harmony2Note: 0,
    lightingCue: 'Chorus',
    postProcessing: 'Default',
    fogState: false,
    strobeState: 'Strobe_Off',
    performer: 1,
    keyframe: 'Off',
    bonusEffect: true,
    beat: 'Strong',
    previousCue: 'Intro',
    executionCount: 5,
    cueStartTime: monotonicNowMs() - 10000,
    timeSinceLastCue: 500,
    totalScore: 10000,
    ...overrides,
  } as CueData
}

describe('dataExtractors', () => {
  describe('extractNetCueDataValue', () => {
    it('extracts previous-cue', () => {
      const cueData = minimalCueData({ previousCue: 'Intro' as any })
      expect(extractNetCueDataValue('previous-cue', cueData, 'my-cue')).toBe('Intro')
    })

    it('extracts song-section', () => {
      const cueData = minimalCueData({ songSection: 'Chorus' as any })
      expect(extractNetCueDataValue('song-section', cueData, 'my-cue')).toBe('Chorus')
    })

    it('extracts beat-type', () => {
      const cueData = minimalCueData({ beat: 'Strong' as any })
      expect(extractNetCueDataValue('beat-type', cueData, 'my-cue')).toBe('Strong')
    })

    it('extracts keyframe', () => {
      const cueData = minimalCueData({ keyframe: 'Next' })
      expect(extractNetCueDataValue('keyframe', cueData, 'my-cue')).toBe('Next')
    })

    it('extracts venue-size', () => {
      const cueData = minimalCueData({ venueSize: 'Large' })
      expect(extractNetCueDataValue('venue-size', cueData, 'my-cue')).toBe('Large')
    })

    it('extracts bass-note-count', () => {
      const cueData = minimalCueData({ bassNotes: [1, 2, 3] as any })
      expect(extractNetCueDataValue('bass-note-count', cueData, 'my-cue')).toBe(3)
    })

    it('extracts drum-note-count', () => {
      const cueData = minimalCueData({ drumNotes: [1, 2] as any })
      expect(extractNetCueDataValue('drum-note-count', cueData, 'my-cue')).toBe(2)
    })

    it('extracts keys-note-count', () => {
      const cueData = minimalCueData({ keysNotes: [1, 2, 3, 4] as any })
      expect(extractNetCueDataValue('keys-note-count', cueData, 'my-cue')).toBe(4)
    })

    it('extracts time-since-cue-start', () => {
      const start = monotonicNowMs() - 5000
      const cueData = minimalCueData({ cueStartTime: start })
      const result = extractNetCueDataValue('time-since-cue-start', cueData, 'my-cue') as number
      expect(result).toBeGreaterThanOrEqual(4000)
      expect(result).toBeLessThanOrEqual(6000)
    })

    it('extracts time-since-last-cue', () => {
      const cueData = minimalCueData({ timeSinceLastCue: 300 })
      expect(extractNetCueDataValue('time-since-last-cue', cueData, 'my-cue')).toBe(300)
    })

    it('extracts fog-state', () => {
      const cueData = minimalCueData({ fogState: true })
      expect(extractNetCueDataValue('fog-state', cueData, 'my-cue')).toBe(true)
    })

    describe('star power', () => {
      const cueData = minimalCueData({
        playerStarPower: [
          { amount: 255, isActive: false },
          { amount: 128, isActive: true },
        ],
        starPowerActiveCount: 1,
        starPowerMaxPercent: 100,
      })

      it('extracts the aggregates', () => {
        expect(extractNetCueDataValue('player-count', cueData, 'my-cue')).toBe(2)
        expect(extractNetCueDataValue('star-power-active', cueData, 'my-cue')).toBe(true)
        expect(extractNetCueDataValue('star-power-active-count', cueData, 'my-cue')).toBe(1)
        expect(extractNetCueDataValue('star-power-max-percent', cueData, 'my-cue')).toBe(100)
      })

      it('extracts each player as a percentage and an active flag', () => {
        expect(extractNetCueDataValue('player-1-star-power', cueData, 'my-cue')).toBe(100)
        expect(extractNetCueDataValue('player-1-star-power-active', cueData, 'my-cue')).toBe(false)
        expect(extractNetCueDataValue('player-2-star-power', cueData, 'my-cue')).toBe(50)
        expect(extractNetCueDataValue('player-2-star-power-active', cueData, 'my-cue')).toBe(true)
      })

      it('leaves a player the frame does not carry undefined', () => {
        expect(extractNetCueDataValue('player-3-star-power', cueData, 'my-cue')).toBeUndefined()
        expect(
          extractNetCueDataValue('player-3-star-power-active', cueData, 'my-cue'),
        ).toBeUndefined()
      })
    })

    it('extracts bonus-effect', () => {
      const cueData = minimalCueData({ bonusEffect: true })
      expect(extractNetCueDataValue('bonus-effect', cueData, 'my-cue')).toBe(true)
    })

    it('extracts performer', () => {
      const cueData = minimalCueData({ performer: 2 })
      expect(extractNetCueDataValue('performer', cueData, 'my-cue')).toBe(2)
    })

    describe('RB3 StageKit LED properties', () => {
      // LEDs 1 and 3 lit in red, LED 5 lit in blue: bits 0, 2 (red) and 4 (blue).
      const banks = { red: 0b00000101, green: 0, blue: 0b00010000, yellow: 0 }
      const led = (overrides?: Partial<CueData>): CueData =>
        minimalCueData({
          ledBanks: banks,
          ledColor: 'red',
          strobeState: 'Strobe_Fast',
          ...overrides,
        })

      it('led-color returns the current bank colour, or transparent when unset', () => {
        expect(extractNetCueDataValue('led-color', led(), 'c')).toBe('red')
        // Unlit → 'transparent' (a real palette colour) so a layered lower look shows through.
        expect(extractNetCueDataValue('led-color', minimalCueData(), 'c')).toBe('transparent')
        expect(extractNetCueDataValue('led-color', led({ ledColor: 'off' }), 'c')).toBe(
          'transparent',
        )
      })

      it('led-states is the aggregate any-bank mask', () => {
        expect(extractNetCueDataValue('led-states', led(), 'c')).toBe(0b00010101)
      })

      it('led-count is the number of lit positions', () => {
        expect(extractNetCueDataValue('led-count', led(), 'c')).toBe(3)
      })

      it('exposes per-bank masks', () => {
        expect(extractNetCueDataValue('led-red-states', led(), 'c')).toBe(0b00000101)
        expect(extractNetCueDataValue('led-blue-states', led(), 'c')).toBe(0b00010000)
        expect(extractNetCueDataValue('led-green-states', led(), 'c')).toBe(0)
      })

      it('exposes per-position booleans', () => {
        expect(extractNetCueDataValue('led-1-on', led(), 'c')).toBe(true)
        expect(extractNetCueDataValue('led-2-on', led(), 'c')).toBe(false)
        expect(extractNetCueDataValue('led-3-on', led(), 'c')).toBe(true)
        expect(extractNetCueDataValue('led-5-on', led(), 'c')).toBe(true)
      })

      it('exposes each position OWN colour (not the single dominant led-color)', () => {
        // LEDs 1 & 3 red, LED 5 blue at once: each position reports its own bank, unlit → transparent.
        expect(extractNetCueDataValue('led-1-color', led(), 'c')).toBe('red')
        expect(extractNetCueDataValue('led-3-color', led(), 'c')).toBe('red')
        expect(extractNetCueDataValue('led-5-color', led(), 'c')).toBe('blue')
        expect(extractNetCueDataValue('led-2-color', led(), 'c')).toBe('transparent')
        expect(extractNetCueDataValue('led-1-color', minimalCueData(), 'c')).toBe('transparent')
      })

      it('strobe-state returns the current strobe', () => {
        expect(extractNetCueDataValue('strobe-state', led(), 'c')).toBe('Strobe_Fast')
      })

      it('defaults to unlit when ledBanks is absent', () => {
        const bare = minimalCueData()
        expect(extractNetCueDataValue('led-states', bare, 'c')).toBe(0)
        expect(extractNetCueDataValue('led-count', bare, 'c')).toBe(0)
        expect(extractNetCueDataValue('led-1-on', bare, 'c')).toBe(false)
      })
    })
  })

  describe('extractAudioCueDataValue', () => {
    function minimalAudioCueData(overrides?: Partial<AudioCueData['audioData']>): AudioCueData {
      return {
        timestamp: 0,
        executionCount: 1,
        audioData: {
          timestamp: 0,
          overallLevel: 0.5,
          bpm: 120,
          beatDetected: false,
          energy: 0.5,
          ...overrides,
        },
        config: DEFAULT_AUDIO_CONFIG,
        enabledBandCount: 0,
      }
    }

    it('audio-beat-duration-ms returns 500 when bpm is 0', () => {
      const cueData = minimalAudioCueData({ bpm: 0 })
      expect(extractAudioCueDataValue('audio-beat-duration-ms', cueData, 'cue-a')).toBe(500)
    })

    it('audio-beat-duration-ms returns 500 when bpm is undefined', () => {
      const cueData = minimalAudioCueData({ bpm: undefined })
      expect(extractAudioCueDataValue('audio-beat-duration-ms', cueData, 'cue-a')).toBe(500)
    })

    it('audio-beat-duration-ms returns round(60000/bpm) when bpm is positive', () => {
      const cueData = minimalAudioCueData({ bpm: 100 })
      expect(extractAudioCueDataValue('audio-beat-duration-ms', cueData, 'cue-a')).toBe(600)
    })
  })

  describe('extractConfigDataValue', () => {
    const warnings = new UnknownValueWarnings('cue-a', true)

    it('returns lights array for known pattern property front-lights-odd', () => {
      const mockLights: TrackedLight[] = [
        { id: 'f1', position: 0, config: {} as any },
        { id: 'f2', position: 1, config: {} as any },
      ]
      const mockLightManager = {
        getLights: jest.fn().mockReturnValue(mockLights),
        getLightsInGroup: jest.fn(),
      } as unknown as DmxLightManager

      const result = extractConfigDataValue('front-lights-odd', mockLightManager, warnings)

      expect(Array.isArray(result)).toBe(true)
      expect(result).toEqual(mockLights)
      expect(mockLightManager.getLights).toHaveBeenCalledWith(['front'], 'odd')
    })

    it('returns 0 for unknown property ID', () => {
      const mockLightManager = {
        getLights: jest.fn(),
        getLightsInGroup: jest.fn(),
      } as unknown as DmxLightManager

      const result = extractConfigDataValue('unknown-property-id', mockLightManager, warnings)

      expect(result).toBe(0)
      expect(mockLightManager.getLights).not.toHaveBeenCalled()
    })

    describe('strobe-lights-array', () => {
      const rigWithStrobeRow = (): DmxLightManager =>
        new DmxLightManager(
          createMockLightingConfig({
            strobeType: ConfigStrobeType.Dedicated,
            frontLights: [rgbLight({ id: 'f1', position: 1 })],
            strobeLights: [rgbLight({ id: 's1', position: 2, group: 'strobe' })],
          }),
        )

      it('holds the strobe row in a strobe cue', () => {
        const lights = extractConfigDataValue('strobe-lights-array', rigWithStrobeRow(), warnings)

        expect(Array.isArray(lights) && lights.map((light) => light.id)).toEqual(['s1'])
      })

      it('holds no lights in a cue that is not a strobe cue, and warns once', () => {
        const entries: LogEntry[] = []
        setLogSink((entry) => entries.push(entry))
        try {
          const lookWarnings = new UnknownValueWarnings('cue-look', false)
          const lightManager = rigWithStrobeRow()

          expect(extractConfigDataValue('strobe-lights-array', lightManager, lookWarnings)).toEqual(
            [],
          )
          expect(extractConfigDataValue('strobe-lights-array', lightManager, lookWarnings)).toEqual(
            [],
          )
          expect(entries.filter((entry) => entry.level === 'warn').map((e) => e.message)).toEqual([
            'Cue cue-look is not a strobe cue, so it lights nothing on the strobe group',
          ])
        } finally {
          resetLogConfiguration()
        }
      })
    })

    const timing = { getFrameIntervalMs: () => 10, getOutputRateHz: () => 20 }

    it('gives the shortest flash the frame and output rates can show', () => {
      const lightManager = new DmxLightManager(createMockLightingConfig())
      expect(extractConfigDataValue('shortest-flash-ms', lightManager, warnings, timing)).toBe(100)
    })

    it('gives a running strobe half the fewest whole frames longer than one send', () => {
      const lightManager = new DmxLightManager(createMockLightingConfig())
      expect(
        extractConfigDataValue('shortest-strobe-half-ms', lightManager, warnings, timing),
      ).toBe(60)
    })

    it('gives the first strobe flash a frame and a send on top of the shortest flash', () => {
      const lightManager = new DmxLightManager(createMockLightingConfig())
      expect(extractConfigDataValue('first-flash-ms', lightManager, warnings, timing)).toBe(160)
    })
  })
})
