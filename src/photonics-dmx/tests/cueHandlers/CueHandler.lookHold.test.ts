import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

import { CueHandler } from '../../cueHandlers/CueHandler'
import { RigClaimState } from '../../cueHandlers/RigClaimState'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { CueStyle, INetCue } from '../../cues/interfaces/INetCue'
import { CueData, CueType, defaultCueData } from '../../cues/types/cueTypes'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { buildSimRig } from '../../sim/simRig'
import { fakeLightingController } from '../helpers/fakeLightingController'

function fakeCue(id: string, style: CueStyle) {
  const execute = jest.fn<INetCue['execute']>()
  const cue: INetCue = { cueId: id, id, style, execute, onStop: jest.fn(), retire: jest.fn() }
  return { cue, execute }
}

function frame(lightingCue: CueType): CueData {
  return { ...defaultCueData, currentScene: 'Gameplay', trackMode: 'tracked', lightingCue }
}

describe('CueHandler look hold', () => {
  let handler: CueHandler
  let strobe: ReturnType<typeof fakeCue>
  let fallback: ReturnType<typeof fakeCue>
  /** Each answer the shared hold gave, in order. */
  let held: boolean[]

  beforeEach(() => {
    const registry = CueRegistry.getInstance()
    strobe = fakeCue('Strobe_Fast', CueStyle.Secondary)
    fallback = fakeCue('Fallback', CueStyle.Primary)
    const resolved: Partial<Record<CueType, INetCue>> = {
      [CueType.Chorus]: fakeCue('Chorus', CueStyle.Primary).cue,
      [CueType.Fallback]: fallback.cue,
      [CueType.Strobe_Fast]: strobe.cue,
    }
    jest
      .spyOn(registry, 'getCueImplementation')
      .mockImplementation((cueType) => resolved[cueType] ?? null)
    jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(null)
    const lookHeld = new RigClaimState()
    held = []
    lookHeld.on('change', (answer: boolean) => held.push(answer))
    handler = new CueHandler(new DmxLightManager(buildSimRig(4, 4, 0)), fakeLightingController(), {
      strobeState: new StrobeStateManager(),
      lookHeld,
    })
    handler.setMotionEnabled(false)
  })

  afterEach(() => {
    handler.shutdown()
    jest.restoreAllMocks()
  })

  it('claims the shared hold through a chart blackout and the Fallback, and lets go on the next look', async () => {
    await handler.handleCue(CueType.Blackout_Fast, frame(CueType.Blackout_Fast))
    expect(held).toEqual([true])

    await handler.handleCue(CueType.Fallback, frame(CueType.Fallback))
    expect(held).toEqual([true])

    await handler.handleCue(CueType.Chorus, frame(CueType.Chorus))
    expect(held).toEqual([true, false])
  })

  it('claims the shared hold when the Fallback follows a look', async () => {
    await handler.handleCue(CueType.Chorus, frame(CueType.Chorus))
    await handler.handleCue(CueType.Fallback, frame(CueType.Fallback))

    expect(held).toEqual([true])
  })

  it('swallows a strobe while the Fallback is the look', async () => {
    await handler.handleCue(CueType.Fallback, frame(CueType.Fallback))
    await handler.handleCue(CueType.Strobe_Fast, {
      ...frame(CueType.Fallback),
      strobeState: 'Strobe_Fast',
    })
    expect(strobe.execute).not.toHaveBeenCalled()

    await handler.handleCue(CueType.Chorus, frame(CueType.Chorus))
    await handler.handleCue(CueType.Strobe_Fast, {
      ...frame(CueType.Chorus),
      strobeState: 'Strobe_Fast',
    })
    expect(strobe.execute).toHaveBeenCalledTimes(1)
  })

  it.each<[string, (h: CueHandler) => void]>([
    ['a song start', (h) => h.notifySongStart()],
    ['a song end', (h) => h.notifySongEnd()],
    ['a session reset', (h) => h.resetSessionState()],
    ['a stop of the active cue', (h) => h.stopActiveCue()],
    ['a release of the look hold', (h) => h.releaseLookHold()],
    ['shutdown', (h) => h.shutdown()],
  ])('lets go of the shared hold on %s', async (_name, letGo) => {
    await handler.handleCue(CueType.Blackout_Fast, frame(CueType.Blackout_Fast))
    letGo(handler)

    expect(held).toEqual([true, false])
  })

  it('plays a strobe tested after the Fallback was tested and stopped', async () => {
    await handler.handleCue(CueType.Fallback, frame(CueType.Fallback))
    handler.stopActiveCue()

    await handler.handleCue(CueType.Strobe_Fast, {
      ...frame(CueType.Fallback),
      strobeState: 'Strobe_Fast',
    })
    expect(strobe.execute).toHaveBeenCalledTimes(1)
  })

  it('plays a strobe tested while the Fallback still runs once the look hold is released', async () => {
    await handler.handleCue(CueType.Fallback, frame(CueType.Fallback))
    handler.releaseLookHold()

    expect(fallback.cue.onStop).not.toHaveBeenCalled()
    await handler.handleCue(CueType.Strobe_Fast, {
      ...frame(CueType.Fallback),
      strobeState: 'Strobe_Fast',
    })
    expect(strobe.execute).toHaveBeenCalledTimes(1)
  })

  it('lets go of the shared hold on a shutdown whose cue fails to stop', async () => {
    fallback.cue.onStop = jest.fn(() => {
      throw new Error('stop failed')
    })
    await handler.handleCue(CueType.Fallback, frame(CueType.Fallback))

    expect(() => handler.shutdown()).toThrow('stop failed')
    expect(held).toEqual([true, false])
    fallback.cue.onStop = jest.fn()
  })
})
