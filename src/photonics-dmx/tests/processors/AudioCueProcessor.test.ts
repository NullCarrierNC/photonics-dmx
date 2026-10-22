/**
 * AudioCueProcessor: strobe slot independent from secondary; getEffective* accessors; the secondary
 * runtime tee (same frame and cue types as the lighting fan-out, solo suppression, idle blank).
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { performance } from 'perf_hooks'
import { AudioCueProcessor } from '../../processors/AudioCueProcessor'
import { AudioCueHandler } from '../../cueHandlers/AudioCueHandler'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { ILightingController } from '../../controllers/sequencer/interfaces'
import { ChainFanout } from '../../controllers/ChainFanout'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import type { RigChain } from '../../controllers/RigChain'
import { AudioCueRegistry } from '../../cues/registries/AudioCueRegistry'
import { IAudioCue } from '../../cues/interfaces/IAudioCue'
import { AudioCueType, audioStrobePeriodMs } from '../../cues/types/audioCueTypes'
import { createMockLightingConfig } from '../helpers/testFixtures'
import {
  DEFAULT_AUDIO_CONFIG,
  DEFAULT_AUDIO_IDLE_DETECTION,
} from '../../listeners/Audio/AudioConfig'
import { AUDIO_IDLE_EFFECT_NAME, AUDIO_IDLE_LAYER } from '../../processors/audioIdleConstants'
import { AudioLightingData } from '../../listeners/Audio/AudioTypes'
import { noopRuntimeBroadcaster } from '../../runtime/broadcaster'
import type { AudioSecondaryRuntime } from '../../processors/AudioSecondaryRuntime'
import { fakeLightingController } from '../helpers/fakeLightingController'

const TEST_GROUP = 'audio-cue-processor-test-group'

/** The period of 'proc-strobe', which runs at medium as any audio strobe without a speed does. */
const PROC_STROBE_PERIOD_MS = audioStrobePeriodMs('proc-strobe')

function makeCue(cueType: AudioCueType, style: IAudioCue['style']): IAudioCue {
  return {
    id: `id:${cueType}`,
    cueType,
    name: cueType,
    description: '',
    style,
    execute: jest.fn(async () => {}) as IAudioCue['execute'],
    onStop: jest.fn(),
  }
}

function minimalLightingData(energy: number): AudioLightingData {
  return {
    timestamp: Date.now(),
    overallLevel: energy,
    bpm: null,
    beatDetected: false,
    energy,
  }
}

type StrobeHooks = Pick<
  AudioSecondaryRuntime,
  'shouldPlayLightingStrobe' | 'shouldMuteLightingForStrobe'
>

function makeSecondaryRuntime(
  decision: { plays: boolean; suppress: boolean } = { plays: true, suppress: false },
  hooks: StrobeHooks = {},
): AudioSecondaryRuntime & Record<string, jest.Mock> {
  return {
    handleFrame: jest.fn(),
    getLastDispatchDecision: jest.fn(() => decision),
    blank: jest.fn(),
    ...hooks,
  } as unknown as AudioSecondaryRuntime & Record<string, jest.Mock>
}

/** Sets the time the processor's next frames read. */
function steerClock(): (ms: number) => void {
  let nowMs = 0
  jest.spyOn(performance, 'now').mockImplementation(() => nowMs)
  return (ms) => {
    nowMs = ms
  }
}

/** AudioCueProcessor fires handleAudioData without awaiting; flush async completion. */
async function flushAudioFrame(): Promise<void> {
  await Promise.resolve()
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

describe('AudioCueProcessor', () => {
  let registry: AudioCueRegistry
  let lightManager: DmxLightManager
  let sequencer: ILightingController
  let processor: AudioCueProcessor
  let fanout: ChainFanout
  let audioConfig: typeof DEFAULT_AUDIO_CONFIG

  beforeEach(() => {
    jest.useRealTimers()
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})

    registry = AudioCueRegistry.getInstance()
    registry.reset()

    const primary = makeCue('proc-primary', 'primary')
    const secondary = makeCue('proc-secondary', 'secondary')
    const strobe = makeCue('proc-strobe', 'strobe')

    registry.registerGroup({
      id: TEST_GROUP,
      name: 'Test',
      description: '',
      cues: new Map<AudioCueType, IAudioCue>([
        ['proc-primary', primary],
        ['proc-secondary', secondary],
        ['proc-strobe', strobe],
      ]),
    })

    const config = createMockLightingConfig()
    lightManager = new DmxLightManager(config)
    sequencer = fakeLightingController()

    audioConfig = {
      ...DEFAULT_AUDIO_CONFIG,
      strobeEnabled: true,
      strobeTriggerThreshold: 0.5,
      strobeProbability: 100,
      idleDetection: {
        ...DEFAULT_AUDIO_IDLE_DETECTION,
        minIdleSeconds: 2,
        resumeSeconds: 1,
        thresholdPct: 50,
      },
    }

    // Wrap the stub light manager + sequencer in a fake chain so the processor's
    // ChainFanout-based fanout has somewhere to dispatch.
    const fakeChain = {
      rigId: 'stub',
      isPrimary: true,
      dmxLightManager: lightManager,
      sequencer,
      cueHandlers: {
        yarg: null,
        rb3: null,
      },
      audioCueHandler: null,
      rb3MenuCueHandler: null,
    } as unknown as RigChain
    fanout = new ChainFanout()
    fanout.setChains([fakeChain])

    processor = new AudioCueProcessor(fanout, noopRuntimeBroadcaster(), audioConfig, {
      preferredCueType: 'proc-primary',
      preferredSecondaryCueType: 'proc-secondary',
      getMotionCueMinimumHoldMs: () => 5000,
    })
    processor.start()
  })

  afterEach(() => {
    processor.shutdown()
    registry.reset()
    jest.restoreAllMocks()
    jest.useFakeTimers()
  })

  it('keeps manual secondary while strobe is active (both execute)', async () => {
    const primary = registry.getCueImplementation('proc-primary')!
    const secondary = registry.getCueImplementation('proc-secondary')!
    const strobeCue = registry.getCueImplementation('proc-strobe')!

    processor.processAudioData(minimalLightingData(0.9))
    await flushAudioFrame()

    expect(primary.execute).toHaveBeenCalled()
    expect(secondary.execute).toHaveBeenCalled()
    expect(strobeCue.execute).toHaveBeenCalled()

    expect(processor.getEffectiveSecondaryCueType()).toBe('proc-secondary')
    expect(processor.getEffectiveStrobeCueType()).toBe('proc-strobe')
  })

  it('applies idle look and skips cue execution when game mode idle threshold sustained', () => {
    let t = 0
    const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => {
      t += 500
      return t
    })
    try {
      processor.enableGameMode({ enabled: true, cueDurationMin: 5, cueDurationMax: 20 })
      const primary = registry.getCueImplementation('proc-primary')!
      ;(primary.execute as jest.Mock).mockClear()

      for (let i = 0; i < 12; i += 1) {
        processor.processAudioData({
          ...minimalLightingData(0.01),
          overallLevel: 0.01,
          energy: 0.01,
        })
      }

      expect(sequencer.setEffect).toHaveBeenCalledWith(
        AUDIO_IDLE_EFFECT_NAME,
        expect.anything(),
        true,
      )
      expect((primary.execute as jest.Mock).mock.calls.length).toBeLessThan(12)
    } finally {
      nowSpy.mockRestore()
      processor.disableGameMode()
    }
  })

  it('idle: setMotionEnabled(false) on enter, no handleAudioData while idle, removeEffect and setMotionEnabled(true) on exit', () => {
    const setMotionSpy = jest.spyOn(AudioCueHandler.prototype, 'setMotionEnabled')
    const handleDataSpy = jest.spyOn(AudioCueHandler.prototype, 'handleAudioData')
    let t = 0
    const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => {
      t += 500
      return t
    })
    try {
      processor.enableGameMode({ enabled: true, cueDurationMin: 5, cueDurationMax: 20 })
      setMotionSpy.mockClear()
      handleDataSpy.mockClear()

      for (let i = 0; i < 12; i += 1) {
        processor.processAudioData({
          ...minimalLightingData(0.01),
          overallLevel: 0.01,
          energy: 0.01,
        })
      }

      expect(setMotionSpy).toHaveBeenCalledWith(false)
      setMotionSpy.mockClear()
      handleDataSpy.mockClear()

      for (let i = 0; i < 4; i += 1) {
        processor.processAudioData({
          ...minimalLightingData(0.01),
          overallLevel: 0.01,
          energy: 0.01,
        })
      }
      expect(handleDataSpy).not.toHaveBeenCalled()
      expect(setMotionSpy).not.toHaveBeenCalled()

      for (let i = 0; i < 10; i += 1) {
        processor.processAudioData({
          ...minimalLightingData(0.9),
          overallLevel: 0.9,
          energy: 0.9,
        })
      }

      expect(sequencer.removeEffect).toHaveBeenCalledWith(AUDIO_IDLE_EFFECT_NAME, AUDIO_IDLE_LAYER)
      expect(setMotionSpy).toHaveBeenCalledWith(true)
    } finally {
      nowSpy.mockRestore()
      setMotionSpy.mockRestore()
      handleDataSpy.mockRestore()
      processor.disableGameMode()
    }
  })

  describe('the audio look', () => {
    it('starts on the first look when the stored pick is a strobe cue', () => {
      const started = new AudioCueProcessor(fanout, noopRuntimeBroadcaster(), audioConfig, {
        preferredCueType: 'proc-strobe',
      })

      expect(started.getCurrentCueType()).toBe('proc-primary')
      started.shutdown()
    })

    it('refuses a strobe cue and keeps the look it has', () => {
      expect(processor.setActiveCueType('proc-strobe')).toBe(false)
      expect(processor.getCurrentCueType()).toBe('proc-primary')
    })

    it('refuses a strobe cue in the secondary slot and keeps the overlay it has', () => {
      expect(processor.setActiveSecondaryCueType('proc-strobe')).toBe(false)
      expect(processor.getSecondaryCueType()).toBe('proc-secondary')
    })

    it('refuses a strobe cue in the secondary slot during Game Mode', () => {
      processor.enableGameMode({ enabled: true, cueDurationMin: 5, cueDurationMax: 20 })
      expect(processor.setActiveSecondaryCueType('proc-strobe')).toBe(false)
      processor.disableGameMode()
      expect(processor.getSecondaryCueType()).toBe('proc-secondary')
    })
  })

  it('getEffectiveSecondaryCueType returns manual secondary only, not strobe', async () => {
    processor.processAudioData(minimalLightingData(0.9))
    await flushAudioFrame()
    expect(processor.getEffectiveSecondaryCueType()).toBe('proc-secondary')
    expect(processor.getEffectiveStrobeCueType()).toBe('proc-strobe')
  })

  it('getEffectiveStrobeCueType is null when energy below threshold', async () => {
    processor.processAudioData(minimalLightingData(0.1))
    await flushAudioFrame()
    expect(processor.getEffectiveStrobeCueType()).toBeNull()
    expect(processor.getEffectiveSecondaryCueType()).toBe('proc-secondary')
  })

  it('rolls the strobe probability once per rising edge above threshold, not every frame', async () => {
    const strobeCue = registry.getCueImplementation('proc-strobe')!
    // 0.5 * 100 = 50, which fails any probability below 50: the roll never succeeds here.
    const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5)

    const fakeChain = {
      rigId: 'stub-low-prob',
      isPrimary: true,
      dmxLightManager: lightManager,
      sequencer,
      cueHandlers: { yarg: null, rb3: null },
      audioCueHandler: null,
      rb3MenuCueHandler: null,
    } as unknown as RigChain
    const chainFanout = new ChainFanout()
    chainFanout.setChains([fakeChain])

    const lowProbProcessor = new AudioCueProcessor(
      chainFanout,
      noopRuntimeBroadcaster(),
      {
        ...DEFAULT_AUDIO_CONFIG,
        strobeEnabled: true,
        strobeTriggerThreshold: 0.5,
        strobeProbability: 10,
      },
      {
        preferredCueType: 'proc-primary',
        preferredSecondaryCueType: 'proc-secondary',
        getMotionCueMinimumHoldMs: () => 5000,
      },
    )
    lowProbProcessor.start()

    lowProbProcessor.processAudioData(minimalLightingData(0.9))
    await flushAudioFrame()
    const callsAfterFirstFrame = randomSpy.mock.calls.length
    expect(callsAfterFirstFrame).toBeGreaterThan(0)
    expect(strobeCue.execute).not.toHaveBeenCalled()

    // Energy stays above threshold for two more frames: without rolling once per rising edge,
    // this would call Math.random again on each of them and, over enough frames, the strobe would
    // fire on most loud passages even at a 10% probability instead of roughly one in ten.
    lowProbProcessor.processAudioData(minimalLightingData(0.9))
    await flushAudioFrame()
    lowProbProcessor.processAudioData(minimalLightingData(0.9))
    await flushAudioFrame()
    expect(randomSpy.mock.calls.length).toBe(callsAfterFirstFrame)
    expect(lowProbProcessor.getEffectiveStrobeCueType()).toBeNull()

    // Dropping back below threshold and rising again is a new edge, so it rolls once more.
    lowProbProcessor.processAudioData(minimalLightingData(0.1))
    await flushAudioFrame()
    lowProbProcessor.processAudioData(minimalLightingData(0.9))
    await flushAudioFrame()
    expect(randomSpy.mock.calls.length).toBeGreaterThan(callsAfterFirstFrame)

    lowProbProcessor.shutdown()
    randomSpy.mockRestore()
  })

  const makeStrobeProcessor = (strobeProbability: number): AudioCueProcessor => {
    const fakeChain = {
      rigId: 'stub-hysteresis',
      isPrimary: true,
      dmxLightManager: lightManager,
      sequencer,
      cueHandlers: { yarg: null, rb3: null },
      audioCueHandler: null,
      rb3MenuCueHandler: null,
    } as unknown as RigChain
    const chainFanout = new ChainFanout()
    chainFanout.setChains([fakeChain])
    return new AudioCueProcessor(
      chainFanout,
      noopRuntimeBroadcaster(),
      {
        ...DEFAULT_AUDIO_CONFIG,
        strobeEnabled: true,
        strobeTriggerThreshold: 0.5,
        strobeProbability,
      },
      {
        preferredCueType: 'proc-primary',
        preferredSecondaryCueType: 'proc-secondary',
        getMotionCueMinimumHoldMs: () => 5000,
      },
    )
  }

  describe('strobe hold for its speed', () => {
    /** One frame of `energy` at `ms`. */
    const frameAt = async (
      processor: AudioCueProcessor,
      at: (ms: number) => void,
      ms: number,
      energy: number,
    ): Promise<void> => {
      at(ms)
      processor.processAudioData(minimalLightingData(energy))
      await flushAudioFrame()
    }

    it('keeps one strobe while energy pulses around the threshold faster than its speed', async () => {
      const at = steerClock()
      const strobeCue = registry.getCueImplementation('proc-strobe')!
      const strobes = new Set<string | null>()

      for (let ms = 0; ms < 1000; ms += 17) {
        await frameAt(processor, at, ms, ms % 34 === 0 ? 0.9 : 0.3)
        strobes.add(processor.getEffectiveStrobeCueType())
      }

      expect([...strobes]).toEqual(['proc-strobe'])
      expect(strobeCue.onStop).not.toHaveBeenCalled()
    })

    it('ends the strobe once energy has stayed at the release level for a period of its speed', async () => {
      const at = steerClock()
      await frameAt(processor, at, 0, 0.9)
      await frameAt(processor, at, 100, 0.3)
      await frameAt(processor, at, 100 + PROC_STROBE_PERIOD_MS - 1, 0.48)
      expect(processor.getEffectiveStrobeCueType()).toBe('proc-strobe')

      await frameAt(processor, at, 100 + PROC_STROBE_PERIOD_MS, 0.48)

      expect(processor.getEffectiveStrobeCueType()).toBeNull()
    })

    it("rolls the next strobe a period of the last one's speed after it ended", async () => {
      const at = steerClock()
      await frameAt(processor, at, 0, 0.9)
      await frameAt(processor, at, 100, 0.3)
      const endedAt = 100 + PROC_STROBE_PERIOD_MS
      await frameAt(processor, at, endedAt, 0.3)

      await frameAt(processor, at, endedAt + PROC_STROBE_PERIOD_MS - 1, 0.9)
      expect(processor.getEffectiveStrobeCueType()).toBeNull()

      await frameAt(processor, at, endedAt + PROC_STROBE_PERIOD_MS, 0.9)
      expect(processor.getEffectiveStrobeCueType()).toBe('proc-strobe')
    })

    it('rolls a passage loud from the frame after the strobe ended once a period has passed', async () => {
      const at = steerClock()
      await frameAt(processor, at, 0, 0.9)
      await frameAt(processor, at, 100, 0.3)
      const endedAt = 100 + PROC_STROBE_PERIOD_MS
      await frameAt(processor, at, endedAt, 0.3)

      const rolled: (string | null)[] = []
      for (let ms = endedAt + 17; ms < endedAt + PROC_STROBE_PERIOD_MS; ms += 17) {
        await frameAt(processor, at, ms, 0.9)
        rolled.push(processor.getEffectiveStrobeCueType())
      }
      expect(rolled.filter((cueType) => cueType !== null)).toEqual([])

      await frameAt(processor, at, endedAt + PROC_STROBE_PERIOD_MS, 0.9)
      expect(processor.getEffectiveStrobeCueType()).toBe('proc-strobe')
    })

    it.each<[string, (p: AudioCueProcessor) => void]>([
      [
        'audio strobes are switched off',
        (p) => p.updateConfig({ ...audioConfig, strobeEnabled: false }),
      ],
      ['the processor stops', (p) => p.stop()],
    ])('ends the strobe at once when %s', async (_, end) => {
      const at = steerClock()
      await frameAt(processor, at, 0, 0.9)

      end(processor)
      await frameAt(processor, at, 17, 0.9)

      expect(processor.getEffectiveStrobeCueType()).toBeNull()
    })
  })

  describe('strobe release hysteresis', () => {
    const feed = async (processor: AudioCueProcessor, energies: number[]): Promise<void> => {
      for (const energy of energies) {
        processor.processAudioData(minimalLightingData(energy))
        await flushAudioFrame()
      }
    }

    it('rolls once while energy jitters around the threshold, and again after a real drop', async () => {
      const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5)
      const processor = makeStrobeProcessor(10)
      processor.start()

      await feed(processor, [0.9])
      const callsAfterRise = randomSpy.mock.calls.length
      expect(callsAfterRise).toBeGreaterThan(0)

      await feed(processor, [0.49, 0.51, 0.48, 0.52, 0.47, 0.53])
      expect(randomSpy.mock.calls.length).toBe(callsAfterRise)

      await feed(processor, [0.3, 0.9])
      expect(randomSpy.mock.calls.length).toBeGreaterThan(callsAfterRise)

      processor.shutdown()
      randomSpy.mockRestore()
    })

    it('holds an active strobe through a dip that stays above the release level', async () => {
      const at = steerClock()
      const processor = makeStrobeProcessor(100)
      processor.start()

      await feed(processor, [0.9])
      expect(processor.getEffectiveStrobeCueType()).not.toBeNull()

      await feed(processor, [0.48])
      expect(processor.getEffectiveStrobeCueType()).not.toBeNull()

      await feed(processor, [0.3])
      at(PROC_STROBE_PERIOD_MS)
      await feed(processor, [0.3])
      expect(processor.getEffectiveStrobeCueType()).toBeNull()

      processor.shutdown()
    })

    it('rolls again after a stop and restart while the audio is still loud', async () => {
      const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.5)
      const processor = makeStrobeProcessor(10)
      processor.start()
      await feed(processor, [0.9])
      const callsBeforeRestart = randomSpy.mock.calls.length

      processor.stop()
      processor.start()
      await feed(processor, [0.9])

      expect(randomSpy.mock.calls.length).toBeGreaterThan(callsBeforeRestart)

      processor.shutdown()
      randomSpy.mockRestore()
    })
  })

  describe('strobe state the panel shows', () => {
    let master: MasterOutputState
    let shown: AudioCueProcessor
    let strobeStates: boolean[]

    beforeEach(() => {
      master = new MasterOutputState()
      const chainFanout = new ChainFanout(master)
      chainFanout.setChains(fanout.getChains())
      shown = new AudioCueProcessor(chainFanout, noopRuntimeBroadcaster(), audioConfig, {
        preferredCueType: 'proc-primary',
        getMotionCueMinimumHoldMs: () => 5000,
      })
      strobeStates = []
      shown.setOnStrobeStateChange((active) => strobeStates.push(active))
      shown.start()
    })

    afterEach(() => {
      shown.shutdown()
    })

    it('shows no strobe firing while Strobes Disabled', () => {
      master.setStrobeOutputEnabled(false)

      shown.processAudioData(minimalLightingData(0.9))

      expect(strobeStates).toEqual([])
    })

    it('shows the strobe stopped once Strobes Disabled refuses it, after strobes come back', () => {
      shown.processAudioData(minimalLightingData(0.9))
      master.setStrobeOutputEnabled(false)
      shown.processAudioData(minimalLightingData(0.9))
      master.setStrobeOutputEnabled(true)
      shown.processAudioData(minimalLightingData(0.9))

      expect(strobeStates).toEqual([true, false])
    })
  })

  describe('strobe watchdog', () => {
    let watched: AudioCueProcessor
    let strobeStates: boolean[]

    beforeEach(() => {
      jest.useFakeTimers()
      jest.setSystemTime(0)
      strobeStates = []
      watched = makeStrobeProcessor(100)
      watched.setOnStrobeStateChange((active) => strobeStates.push(active))
      watched.start()
      watched.processAudioData(minimalLightingData(0.9))
    })

    afterEach(() => {
      watched.shutdown()
    })

    it('stops a strobe 2 s after the audio frames stop', () => {
      const strobeCue = registry.getCueImplementation('proc-strobe')!
      expect(watched.getEffectiveStrobeCueType()).toBe('proc-strobe')

      jest.advanceTimersByTime(2500)

      expect(watched.getEffectiveStrobeCueType()).toBeNull()
      expect(strobeCue.onStop).toHaveBeenCalled()
      expect(strobeStates).toEqual([true, false])
    })

    it('leaves a strobe running while loud frames keep arriving', () => {
      for (let elapsed = 0; elapsed < 6000; elapsed += 500) {
        jest.advanceTimersByTime(500)
        watched.processAudioData(minimalLightingData(0.9))
      }

      expect(watched.getEffectiveStrobeCueType()).toBe('proc-strobe')
      expect(strobeStates).toEqual([true])
    })

    it('leaves a strobe running 1.9 s after the last frame', () => {
      jest.advanceTimersByTime(1900)

      expect(watched.getEffectiveStrobeCueType()).toBe('proc-strobe')
    })

    it('lifts the lighting mute when it cuts a strobe', () => {
      watched.setSecondaryRuntime(
        makeSecondaryRuntime(undefined, { shouldMuteLightingForStrobe: () => true }),
      )
      watched.processAudioData(minimalLightingData(0.9))
      expect(sequencer.holdOcclusion).toHaveBeenLastCalledWith(true)

      jest.advanceTimersByTime(2500)

      expect(sequencer.holdOcclusion).toHaveBeenLastCalledWith(false)
    })

    it('rolls again when loud frames return after the cut', () => {
      jest.advanceTimersByTime(2500)

      watched.processAudioData(minimalLightingData(0.9))

      expect(watched.getEffectiveStrobeCueType()).toBe('proc-strobe')
      expect(strobeStates).toEqual([true, false, true])
    })
  })

  it('tees each frame to the secondary runtime with the lighting cue types', async () => {
    const runtime = makeSecondaryRuntime()
    processor.setSecondaryRuntime(runtime)

    processor.processAudioData(minimalLightingData(0.9))
    await flushAudioFrame()

    expect(runtime.handleFrame).toHaveBeenCalledWith(
      expect.objectContaining({ enabledBandCount: DEFAULT_AUDIO_CONFIG.bands.length }),
      'proc-primary',
      'proc-strobe',
    )
  })

  it('clears the lighting once and holds the look back while the secondary runs solo', async () => {
    const primary = registry.getCueImplementation('proc-primary')!
    const secondary = registry.getCueImplementation('proc-secondary')!
    const clearSpy = jest.spyOn(AudioCueHandler.prototype, 'clearCurrentCue')
    processor.setSecondaryRuntime(makeSecondaryRuntime({ plays: true, suppress: true }))

    processor.processAudioData(minimalLightingData(0.9))
    processor.processAudioData(minimalLightingData(0.9))
    await flushAudioFrame()

    expect(primary.execute).not.toHaveBeenCalled()
    expect(secondary.execute).not.toHaveBeenCalled()
    expect(clearSpy).toHaveBeenCalledTimes(1)
  })

  it('resumes the lighting when the secondary stops suppressing', async () => {
    const primary = registry.getCueImplementation('proc-primary')!
    const decision = { plays: true, suppress: true }
    processor.setSecondaryRuntime(makeSecondaryRuntime(decision))

    processor.processAudioData(minimalLightingData(0.9))
    await flushAudioFrame()
    expect(primary.execute).not.toHaveBeenCalled()

    decision.suppress = false
    processor.processAudioData(minimalLightingData(0.9))
    await flushAudioFrame()
    expect(primary.execute).toHaveBeenCalled()
  })

  it('blanks the secondary when the audio goes idle', () => {
    const runtime = makeSecondaryRuntime()
    processor.setSecondaryRuntime(runtime)
    let t = 0
    const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => {
      t += 500
      return t
    })
    try {
      processor.enableGameMode({ enabled: true, cueDurationMin: 5, cueDurationMax: 20 })

      for (let i = 0; i < 12; i += 1) {
        processor.processAudioData({ ...minimalLightingData(0.01) })
      }

      expect(runtime.blank).toHaveBeenCalledTimes(1)
    } finally {
      nowSpy.mockRestore()
      processor.disableGameMode()
    }
  })

  describe('lighting strobe with a secondary runtime', () => {
    it.each<[string, StrobeHooks]>([
      ['with no strobe hook', {}],
      ['that reports the lighting strobe plays', { shouldPlayLightingStrobe: () => true }],
    ])(
      'plays the audio strobe on the lighting under a solo look from a secondary %s',
      async (_, hooks) => {
        const primary = registry.getCueImplementation('proc-primary')!
        const strobeCue = registry.getCueImplementation('proc-strobe')!
        processor.setSecondaryRuntime(makeSecondaryRuntime({ plays: true, suppress: true }, hooks))

        processor.processAudioData(minimalLightingData(0.9))
        processor.processAudioData(minimalLightingData(0.9))
        await flushAudioFrame()

        expect(strobeCue.execute).toHaveBeenCalledTimes(2)
        expect(primary.execute).not.toHaveBeenCalled()
      },
    )

    it.each([
      ['a solo look', true],
      ['a shared look', false],
    ])(
      'holds the lighting strobe back under %s when the secondary reports it does not play',
      async (_, suppress) => {
        const strobeCue = registry.getCueImplementation('proc-strobe')!
        const runtime = makeSecondaryRuntime(
          { plays: true, suppress },
          { shouldPlayLightingStrobe: () => false },
        )
        processor.setSecondaryRuntime(runtime)

        processor.processAudioData(minimalLightingData(0.9))
        await flushAudioFrame()

        expect(strobeCue.execute).not.toHaveBeenCalled()
        expect(runtime.handleFrame).toHaveBeenCalledWith(
          expect.anything(),
          'proc-primary',
          'proc-strobe',
        )
        expect(processor.getEffectiveStrobeCueType()).toBe('proc-strobe')
      },
    )

    it('leaves the strobe out of a slot sync when the secondary reports it does not play', async () => {
      const syncSpy = jest.spyOn(AudioCueHandler.prototype, 'syncSlots')
      processor.setSecondaryRuntime(
        makeSecondaryRuntime(undefined, { shouldPlayLightingStrobe: () => false }),
      )
      processor.processAudioData(minimalLightingData(0.9))
      await flushAudioFrame()

      processor.refreshCueSelection()

      expect(syncSpy).toHaveBeenLastCalledWith(
        { primary: 'proc-primary', secondary: 'proc-secondary', strobe: null },
        expect.anything(),
      )
    })

    it('holds the lighting dark once while a strobe runs and lifts it when the strobe ends', async () => {
      const at = steerClock()
      processor.setSecondaryRuntime(
        makeSecondaryRuntime(undefined, { shouldMuteLightingForStrobe: () => true }),
      )

      processor.processAudioData(minimalLightingData(0.9))
      processor.processAudioData(minimalLightingData(0.9))
      await flushAudioFrame()
      expect(sequencer.holdOcclusion).toHaveBeenCalledTimes(1)
      expect(sequencer.holdOcclusion).toHaveBeenLastCalledWith(true)

      processor.processAudioData(minimalLightingData(0.1))
      at(PROC_STROBE_PERIOD_MS)
      processor.processAudioData(minimalLightingData(0.1))
      await flushAudioFrame()
      expect(sequencer.holdOcclusion).toHaveBeenLastCalledWith(false)
    })

    it.each<[string, (p: AudioCueProcessor) => void]>([
      ['the processor stops', (p) => p.stop()],
      ['the secondary is detached', (p) => p.setSecondaryRuntime(null)],
    ])('lifts the lighting mute when %s', async (_, end) => {
      processor.setSecondaryRuntime(
        makeSecondaryRuntime(undefined, { shouldMuteLightingForStrobe: () => true }),
      )
      processor.processAudioData(minimalLightingData(0.9))
      await flushAudioFrame()

      end(processor)

      expect(sequencer.holdOcclusion).toHaveBeenLastCalledWith(false)
    })

    it('lifts the lighting mute when the audio goes idle with a strobe running', () => {
      processor.setSecondaryRuntime(
        makeSecondaryRuntime(undefined, { shouldMuteLightingForStrobe: () => true }),
      )
      let t = 0
      const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => {
        t += 500
        return t
      })
      try {
        processor.enableGameMode({ enabled: true, cueDurationMin: 5, cueDurationMax: 20 })
        processor.processAudioData(minimalLightingData(0.9))
        expect(sequencer.holdOcclusion).toHaveBeenLastCalledWith(true)

        for (let i = 0; i < 12; i += 1) {
          processor.processAudioData({ ...minimalLightingData(0.9), overallLevel: 0.01 })
        }

        expect(sequencer.holdOcclusion).toHaveBeenLastCalledWith(false)
      } finally {
        nowSpy.mockRestore()
        processor.disableGameMode()
      }
    })

    it.each<[string, AudioSecondaryRuntime | null]>([
      ['no secondary', null],
      ['a secondary with no mute hook', makeSecondaryRuntime()],
    ])('leaves the lighting visible for a strobe with %s', async (_, runtime) => {
      processor.setSecondaryRuntime(runtime)

      processor.processAudioData(minimalLightingData(0.9))
      await flushAudioFrame()

      expect(sequencer.holdOcclusion).not.toHaveBeenCalled()
    })
  })
})
