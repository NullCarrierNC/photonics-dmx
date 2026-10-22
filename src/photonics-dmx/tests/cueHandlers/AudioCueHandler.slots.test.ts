import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { AudioCueHandler } from '../../cueHandlers/AudioCueHandler'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { AudioCueRegistry } from '../../cues/registries/AudioCueRegistry'
import type { IAudioCue } from '../../cues/interfaces/IAudioCue'
import type { DmxLightManager } from '../../controllers/DmxLightManager'
import { DEFAULT_AUDIO_CONFIG } from '../../listeners/Audio/AudioConfig'
import type { AudioLightingData } from '../../listeners/Audio/AudioTypes'
import { fakeLightingController } from '../helpers/fakeLightingController'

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
