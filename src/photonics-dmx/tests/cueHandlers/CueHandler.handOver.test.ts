import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { CueHandler } from '../../cueHandlers/CueHandler'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { CueStyle, type INetCue } from '../../cues/interfaces/INetCue'
import { CueType, defaultCueData, type CueData } from '../../cues/types/cueTypes'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { HAND_OVER_FADE_MS } from '../../controllers/sequencer/lookHandOver'
import { createMockLightingConfig } from '../helpers/testFixtures'
import { fakeLightingController } from '../helpers/fakeLightingController'

function fakeCue(id: string, cueType: CueType) {
  return {
    cueId: cueType,
    id,
    style: CueStyle.Primary,
    execute: jest.fn<INetCue['execute']>(),
    onStop: jest.fn<() => void>(),
    retire: jest.fn<INetCue['retire']>(),
  } satisfies INetCue
}

function frame(lightingCue: CueType, preferredCueGroup: string): CueData {
  return { ...defaultCueData, currentScene: 'Gameplay', lightingCue, preferredCueGroup }
}

describe('CueHandler primary hand-over', () => {
  const g1Verse = fakeCue('g1-verse', CueType.Verse)
  const g1Chorus = fakeCue('g1-chorus', CueType.Chorus)
  const g2Verse = fakeCue('g2-verse', CueType.Verse)
  const handOver = jest.fn()
  const sequencer = fakeLightingController()
  let captureLook: jest.SpiedFunction<typeof sequencer.captureLook>
  let handler: CueHandler

  beforeEach(() => {
    const registry = CueRegistry.create()
    registry.registerGroup({
      id: 'g1',
      name: 'g1',
      cues: new Map<CueType, INetCue>([
        [CueType.Verse, g1Verse],
        [CueType.Chorus, g1Chorus],
      ]),
    })
    registry.registerGroup({ id: 'g2', name: 'g2', cues: new Map([[CueType.Verse, g2Verse]]) })
    registry.setEnabledGroups(['g1', 'g2'])
    registry.setActiveGroups(['g1', 'g2'])
    jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(null)
    captureLook = jest.spyOn(sequencer, 'captureLook').mockReturnValue(handOver)
    handler = new CueHandler(new DmxLightManager(createMockLightingConfig()), sequencer, {
      registry,
    })
  })

  afterEach(() => {
    handler.shutdown()
    jest.clearAllMocks()
    jest.restoreAllMocks()
  })

  it('fades the outgoing look over another group taking the same cue type', async () => {
    await handler.handleCue(CueType.Verse, frame(CueType.Verse, 'g1'))
    await handler.handleCue(CueType.Verse, frame(CueType.Verse, 'g2'))

    expect(captureLook).toHaveBeenCalledTimes(1)
    expect(captureLook.mock.invocationCallOrder[0]).toBeLessThan(
      g1Verse.onStop.mock.invocationCallOrder[0],
    )
    expect(handOver).toHaveBeenCalledWith(HAND_OVER_FADE_MS)
    expect(handOver.mock.invocationCallOrder[0]).toBeGreaterThan(
      g2Verse.execute.mock.invocationCallOrder[0],
    )
  })

  it('cuts straight to a different cue type', async () => {
    await handler.handleCue(CueType.Verse, frame(CueType.Verse, 'g1'))
    await handler.handleCue(CueType.Chorus, frame(CueType.Chorus, 'g1'))

    expect(captureLook).not.toHaveBeenCalled()
  })
})
