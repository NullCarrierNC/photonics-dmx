import fs from 'fs'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { CueHandler } from '../../cueHandlers/CueHandler'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { MotionNodeCue } from '../../cues/node/runtime/MotionNodeCue'
import { AudioMotionNodeCue } from '../../cues/node/runtime/AudioMotionNodeCue'
import { NodeCueCompiler } from '../../cues/node/compiler/NodeCueCompiler'
import {
  validateAudioNodeCueFile,
  validateYargNodeCueFile,
} from '../../cues/node/schema/validation'
import { CueType, defaultCueData, type CueData } from '../../cues/types/cueTypes'
import type { AudioCueData } from '../../cues/types/audioCueTypes'
import type { ResolvedMotionPatternSetting } from '../../cues/node/compiler/ActionEffectFactory'
import { DEFAULT_AUDIO_CONFIG } from '../../listeners/Audio/AudioConfig'
import { DEFAULT_BEAT_MS } from '../../helpers/tempo'
import { MAX_MOTION_PATTERN_SPEED_HZ } from '../../constants/nodeConstants'
import { setLogSink, type LogEntry } from '../../../shared/logger'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'

const CUES_DIR = path.join(__dirname, '../../../../resources/defaults/node-data/cues')

/** Each bundled tempo-paced motion cue and N, where the cue runs at BPM / N Hz. */
const BPM_PER_HZ: Array<[string, number]> = [
  ['motion-wave-slow', 240],
  ['motion-wave-fan-slow', 240],
  ['motion-nod-slow', 120],
  ['motion-cw-sync-slow', 480],
  ['motion-ccw-sync-slow', 480],
  ['motion-counter-rotating-slow', 480],
  ['motion-cw-fan-slow', 480],
  ['motion-ccw-fan-slow', 480],
  ['motion-counter-rotating-fan-slow', 480],
  ['motion-pendulum-slow', 240],
  ['motion-pendulum-fan-slow', 240],
  ['motion-figure8-slow', 240],
]

/** A counter rotating cue runs one pattern per half of the rig, any other cue runs one. */
const RUNS_PER_CUE: Record<string, number> = {
  'motion-counter-rotating-slow': 2,
  'motion-counter-rotating-fan-slow': 2,
}

const FALLBACK_BPM = 60000 / DEFAULT_BEAT_MS

/** Each cue at each tempo in `bpms` that keeps it under the motion speed ceiling. */
const atTempos = (bpms: number[]): Array<[string, number, number]> =>
  BPM_PER_HZ.flatMap(([id, bpmPerHz]) =>
    bpms
      .filter((bpm) => bpm / bpmPerHz <= MAX_MOTION_PATTERN_SPEED_HZ)
      .map((bpm): [string, number, number] => [id, bpmPerHz, bpm]),
  )

function readLibrary(file: string): unknown {
  return JSON.parse(fs.readFileSync(path.join(CUES_DIR, file), 'utf8'))
}

function yargMotionCue(id: string): MotionNodeCue {
  const result = validateYargNodeCueFile(readLibrary('yarg/yarg-motion-default.json'))
  if (!result.valid) throw new Error('yarg-motion-default.json failed validation')
  const def = result.data.cues.find((c) => c.id === id)
  if (!def) throw new Error(`motion cue ${id} not found`)
  return new MotionNodeCue('yarg-motion-default', NodeCueCompiler.compileCue(def, 'yarg'))
}

function audioMotionCue(id: string): AudioMotionNodeCue {
  const result = validateAudioNodeCueFile(readLibrary('audio/audio-motion-default.json'))
  if (!result.valid) throw new Error('audio-motion-default.json failed validation')
  const def = result.data.cues.find((c) => c.id === id)
  if (!def) throw new Error(`motion cue ${id} not found`)
  return new AudioMotionNodeCue('audio-motion-default', NodeCueCompiler.compileCue(def, 'audio'))
}

const yargFrame = (bpm: number): CueData =>
  bpm > 0
    ? {
        ...defaultCueData,
        currentScene: 'Gameplay',
        trackMode: 'tracked',
        beatsPerMinute: bpm,
        lightingCue: CueType.Verse,
      }
    : {
        ...defaultCueData,
        currentScene: 'Menu',
        trackMode: 'tracked',
        beatsPerMinute: 0,
        lightingCue: CueType.Menu,
      }

const audioFrame = (bpm: number): AudioCueData => ({
  timestamp: 0,
  executionCount: 1,
  audioData: { timestamp: 0, overallLevel: 0.5, bpm, beatDetected: false, energy: 0.5 },
  config: DEFAULT_AUDIO_CONFIG,
  enabledBandCount: 0,
})

describe('the bundled motion cues paced off the song tempo', () => {
  let harness: SequencerHarness
  let warnings: string[]
  let speeds: number[]

  beforeEach(() => {
    harness = createSequencerHarness({ frontCount: 2, backCount: 2, movingHead: true })
    warnings = []
    setLogSink((entry: LogEntry) => {
      if (entry.level === 'warn' || entry.level === 'error') warnings.push(entry.message)
    })
    speeds = []
    const addMotionPattern = harness.sequencer.addMotionPattern.bind(harness.sequencer)
    jest
      .spyOn(harness.sequencer, 'addMotionPattern')
      .mockImplementation((name, config: ResolvedMotionPatternSetting, lights, layer, rampUp) => {
        speeds.push(config.speedHz)
        addMotionPattern(name, config, lights, layer, rampUp)
      })
  })

  afterEach(() => {
    setLogSink(undefined)
    harness.cleanup()
    jest.restoreAllMocks()
  })

  /** The distinct pan/tilt pairs the heads pass through over `frames` samples `stepMs` apart. */
  function positions(frames: number, stepMs: number): Set<string> {
    const seen = new Set<string>()
    for (let i = 0; i < frames; i++) {
      harness.advanceBy(stepMs)
      for (const id of harness.allLightIds) {
        const state = harness.getLightState(id)
        seen.add(`${state?.pan}/${state?.tilt}`)
      }
    }
    return seen
  }

  /** Asserts the cue submitted one run per half of the rig it drives, each moving at `hz`. */
  function expectSpeeds(id: string, hz: number): void {
    expect(speeds).toHaveLength(RUNS_PER_CUE[id] ?? 1)
    for (const speed of speeds) expect(speed).toBeCloseTo(hz, 10)
  }

  describe('in YARG', () => {
    let handler: CueHandler

    function playYarg(id: string): CueHandler {
      const registry = CueRegistry.getInstance()
      jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(yargMotionCue(id))
      jest.spyOn(registry, 'getCueImplementation').mockReturnValue(null)
      handler = new CueHandler(harness.lightManager, harness.sequencer, {
        getMotionCueMinimumHoldMs: () => 0,
        getMotionCueProbabilityPercent: () => 100,
      })
      return handler
    }

    afterEach(() => {
      handler.shutdown()
    })

    it.each(BPM_PER_HZ)(
      '%s moves the heads at the fallback tempo on a menu frame with no BPM',
      async (id, bpmPerHz) => {
        await playYarg(id).handleCue(CueType.Menu, yargFrame(0))

        expect(warnings).toEqual([])
        expectSpeeds(id, FALLBACK_BPM / bpmPerHz)
        expect(positions(40, 50).size).toBeGreaterThan(3)
      },
    )

    it.each(atTempos([40, 100, 150, 200, 300]))(
      '%s runs at BPM / %d Hz at %d BPM',
      async (id, bpmPerHz, bpm) => {
        await playYarg(id).handleCue(CueType.Verse, yargFrame(bpm))

        expect(warnings).toEqual([])
        expectSpeeds(id, bpm / bpmPerHz)
      },
    )
  })

  describe('in audio', () => {
    it.each(BPM_PER_HZ)(
      '%s moves the heads at the fallback tempo before a tempo is detected',
      async (id, bpmPerHz) => {
        await audioMotionCue(id).execute(audioFrame(0), harness.sequencer, harness.lightManager)

        expect(warnings).toEqual([])
        expectSpeeds(id, FALLBACK_BPM / bpmPerHz)
        expect(positions(40, 50).size).toBeGreaterThan(3)
      },
    )

    it.each(atTempos([40, 100, 120]))(
      '%s runs at BPM / %d Hz at %d BPM',
      async (id, bpmPerHz, bpm) => {
        await audioMotionCue(id).execute(audioFrame(bpm), harness.sequencer, harness.lightManager)

        expect(warnings).toEqual([])
        expectSpeeds(id, bpm / bpmPerHz)
      },
    )
  })
})
