import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { AudioCueHandler } from '../../cueHandlers/AudioCueHandler'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { AudioCueRegistry } from '../../cues/registries/AudioCueRegistry'
import type { IAudioCue } from '../../cues/interfaces/IAudioCue'
import type { DmxLightManager } from '../../controllers/DmxLightManager'
import { DEFAULT_AUDIO_CONFIG } from '../../listeners/Audio/AudioConfig'
import type { AudioLightingData } from '../../listeners/Audio/AudioTypes'
import { fakeLightingController } from '../helpers/fakeLightingController'
import { resetLogConfiguration, setLogSink, type LogEntry } from '../../../shared/logger'

const FRAME: AudioLightingData = {
  timestamp: 0,
  overallLevel: 0.9,
  bpm: null,
  beatDetected: false,
  energy: 0.9,
}

describe.each([
  ['enabled', true],
  ['disabled', false],
])('AudioCueHandler look slots with Strobes %s', (_label, strobesOn) => {
  let execute: jest.Mock<IAudioCue['execute']>
  let handler: AudioCueHandler

  beforeEach(() => {
    execute = jest.fn<IAudioCue['execute']>()
    const strobe: IAudioCue = {
      id: 'strobe',
      cueType: 'strobe',
      name: 'Strobe',
      description: '',
      style: 'strobe',
      execute,
    }
    jest.spyOn(AudioCueRegistry.getInstance(), 'getCueImplementation').mockReturnValue(strobe)
    const strobeState = new StrobeStateManager({
      isStrobeOutputEnabled: () => strobesOn,
      subscribe: () => () => {},
    })
    handler = new AudioCueHandler({} as DmxLightManager, fakeLightingController(), {
      strobeState,
    })
  })

  afterEach(() => {
    handler.destroy()
    jest.restoreAllMocks()
  })

  it('plays no strobe cue as the primary look', async () => {
    await handler.handleAudioData(FRAME, DEFAULT_AUDIO_CONFIG, { primary: 'strobe' }, 3)

    expect(execute).not.toHaveBeenCalled()
  })

  it('plays no strobe cue as the secondary overlay', async () => {
    await handler.handleAudioData(
      FRAME,
      DEFAULT_AUDIO_CONFIG,
      { primary: '', secondary: 'strobe' },
      3,
    )

    expect(execute).not.toHaveBeenCalled()
  })
})

describe.each([
  ['primary', (cueType: string) => ({ primary: cueType })],
  ['secondary', (cueType: string) => ({ primary: '', secondary: cueType })],
] as const)('AudioCueHandler %s slot whose cue fails to stop', (slot, assign) => {
  let cues: Record<string, ReturnType<typeof makeCue>>
  let handler: AudioCueHandler

  function makeCue(id: string, style: IAudioCue['style']) {
    return {
      id,
      cueType: id,
      name: id,
      description: '',
      style,
      execute: jest.fn<IAudioCue['execute']>(),
      onStop: jest.fn<NonNullable<IAudioCue['onStop']>>(),
    }
  }

  beforeEach(() => {
    cues = {
      old: makeCue('old', slot),
      next: makeCue('next', slot),
      strobe: makeCue('strobe', 'strobe'),
    }
    cues.old.onStop.mockImplementation(() => {
      throw new Error('stop failed')
    })
    jest
      .spyOn(AudioCueRegistry.getInstance(), 'getCueImplementation')
      .mockImplementation((cueType) => cues[cueType] ?? null)
    handler = new AudioCueHandler({} as DmxLightManager, fakeLightingController())
  })

  afterEach(() => {
    handler.destroy()
    jest.restoreAllMocks()
  })

  it.each([
    ['another cue', 'next'],
    ['no cue', ''],
    ['a missing cue', 'missing'],
    ['a strobe cue', 'strobe'],
  ])('changes to %s and logs the failed stop', async (_label, cueType) => {
    await handler.handleAudioData(FRAME, DEFAULT_AUDIO_CONFIG, assign('old'), 3)

    const entries: LogEntry[] = []
    setLogSink((entry) => entries.push(entry))
    try {
      await handler.handleAudioData(FRAME, DEFAULT_AUDIO_CONFIG, assign(cueType), 3)
      await handler.handleAudioData(FRAME, DEFAULT_AUDIO_CONFIG, assign(cueType), 3)
    } finally {
      resetLogConfiguration()
    }

    expect(cues.old.onStop).toHaveBeenCalledTimes(1)
    expect(cues.old.execute).toHaveBeenCalledTimes(1)
    expect(cues.next.execute).toHaveBeenCalledTimes(cueType === 'next' ? 2 : 0)
    expect(entries.some((e) => e.message.includes(`Failed stopping the ${slot} cue`))).toBe(true)
  })
})

describe('AudioCueHandler clearing a look whose cue fails to stop', () => {
  function makeCue(id: string, style?: IAudioCue['style']) {
    return {
      id,
      cueType: id,
      name: id,
      description: '',
      style,
      execute: jest.fn<IAudioCue['execute']>(),
      onStop: jest.fn<NonNullable<IAudioCue['onStop']>>(),
      stopAndClearEffects: jest.fn<NonNullable<IAudioCue['stopAndClearEffects']>>(),
    }
  }

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each([
    ['primary', 'stopping the primary cue'],
    ['secondary', 'stopping the secondary cue'],
    ['motion', 'stopping motion'],
  ] as const)('stops the rest and logs it when the %s cue throws', (failing, what) => {
    const cues = {
      primary: makeCue('look', 'primary'),
      secondary: makeCue('overlay', 'secondary'),
      motion: makeCue('motion'),
    }
    cues[failing].stopAndClearEffects.mockImplementation(() => {
      throw new Error('stop failed')
    })
    const registry = AudioCueRegistry.getInstance()
    jest
      .spyOn(registry, 'getCueImplementation')
      .mockImplementation((cueType) => (cueType === 'look' ? cues.primary : cues.secondary))
    jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(cues.motion)
    const handler = new AudioCueHandler({} as DmxLightManager, fakeLightingController())
    handler.syncSlots({ primary: 'look', secondary: 'overlay' })

    const entries: LogEntry[] = []
    setLogSink((entry) => entries.push(entry))
    try {
      handler.clearCurrentCue()
    } finally {
      resetLogConfiguration()
    }

    for (const cue of Object.values(cues)) {
      expect(cue.stopAndClearEffects).toHaveBeenCalledTimes(1)
    }
    expect(entries.some((e) => e.message.includes(`Failed ${what}`))).toBe(true)

    // Both look slots are empty, so a frame with nothing in them stops neither cue again.
    handler.syncSlots({ primary: '', secondary: '' })
    expect(cues.primary.onStop).not.toHaveBeenCalled()
    expect(cues.secondary.onStop).not.toHaveBeenCalled()
    handler.destroy()
  })
})

describe('AudioCueHandler strobe whose cue fails to stop', () => {
  let cues: Record<string, ReturnType<typeof makeCue>>
  let handler: AudioCueHandler

  function makeCue(id: string) {
    return {
      id,
      cueType: id,
      name: id,
      description: '',
      style: 'strobe' as const,
      execute: jest.fn<IAudioCue['execute']>(),
      onStop: jest.fn<NonNullable<IAudioCue['onStop']>>(),
      stopAndClearEffects: jest.fn<NonNullable<IAudioCue['stopAndClearEffects']>>(),
    }
  }

  function logged(run: () => void): LogEntry[] {
    const entries: LogEntry[] = []
    setLogSink((entry) => entries.push(entry))
    try {
      run()
    } finally {
      resetLogConfiguration()
    }
    return entries
  }

  beforeEach(() => {
    cues = { old: makeCue('old'), next: makeCue('next') }
    for (const stop of [cues.old.onStop, cues.old.stopAndClearEffects]) {
      stop.mockImplementation(() => {
        throw new Error('stop failed')
      })
    }
    jest
      .spyOn(AudioCueRegistry.getInstance(), 'getCueImplementation')
      .mockImplementation((cueType) => cues[cueType] ?? null)
    handler = new AudioCueHandler({} as DmxLightManager, fakeLightingController())
    handler.syncSlots({ primary: '', strobe: 'old' })
  })

  afterEach(() => {
    handler.destroy()
    jest.restoreAllMocks()
  })

  it('plays the strobe that replaces it and logs the failure', async () => {
    const entries = logged(() => handler.syncSlots({ primary: '', strobe: 'next' }))
    await handler.handleAudioData(FRAME, DEFAULT_AUDIO_CONFIG, { primary: '', strobe: 'next' }, 3)

    expect(cues.old.onStop).toHaveBeenCalledTimes(1)
    expect(cues.next.execute).toHaveBeenCalledTimes(1)
    expect(entries.some((e) => e.message.includes('Failed stopping the strobe'))).toBe(true)
  })

  it.each([
    ['a missing strobe is asked for', () => handler.syncSlots({ primary: '', strobe: 'missing' })],
    ['the look is cleared', () => handler.clearCurrentCue()],
  ])('gives up the strobe slot and logs the failure when %s', (_label, run) => {
    const entries = logged(run)

    expect(handler.holdsStrobe()).toBe(false)
    expect(entries.some((e) => e.message.includes('Failed stopping the strobe'))).toBe(true)
  })
})
