import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { CueHandler } from '../../cueHandlers/CueHandler'
import type { CueRuntime } from '../../cueHandlers/CueRuntime'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { CueStyle, type INetCue } from '../../cues/interfaces/INetCue'
import { CueType, defaultCueData, type CueData } from '../../cues/types/cueTypes'
import { YargNetworkListener } from '../../listeners/YARG/YargNetworkListener'
import type { DmxLightManager } from '../../controllers/DmxLightManager'
import { fakeLightingController } from '../helpers/fakeLightingController'

type FakeCue = INetCue & { execute: jest.Mock }

const fakeCue = (style: CueStyle, id: string): FakeCue =>
  ({ cueId: id, id, style, execute: jest.fn(), onStop: jest.fn() }) as unknown as FakeCue

const frame = (fields: Partial<CueData>): CueData => ({
  ...defaultCueData,
  trackMode: 'tracked',
  ...fields,
})

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('a YARG song that opens on a strobe', () => {
  const running: Array<{ listener: YargNetworkListener; handler: CueHandler }> = []

  afterEach(async () => {
    for (const { listener, handler } of running.splice(0)) {
      await listener.shutdown()
      handler.shutdown()
    }
  })

  it('plays the strobe after the song-start blackout on frames carrying the menu cue', async () => {
    const registry = CueRegistry.create()
    const menu = fakeCue(CueStyle.Primary, 'menu')
    const strobe = fakeCue(CueStyle.Secondary, 'strobe')
    jest
      .spyOn(registry, 'getCueImplementation')
      .mockImplementation((cueType: CueType) =>
        String(cueType).startsWith('Strobe') ? strobe : menu,
      )
    jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(null)
    const sequencer = fakeLightingController()
    const handler = new CueHandler({} as DmxLightManager, sequencer, { registry })
    handler.setMotionEnabled(false)
    const listener = new YargNetworkListener(handler as unknown as CueRuntime, {
      getFallbackCueTimeMs: () => 0,
    })
    running.push({ listener, handler })

    listener.processCueData(frame({ currentScene: 'Menu', lightingCue: CueType.Menu }))
    await settle()
    for (const beat of ['Off', 'Strong', 'Off'] as const) {
      listener.processCueData(
        frame({
          currentScene: 'Gameplay',
          lightingCue: CueType.Menu,
          strobeState: 'Strobe_Fast',
          beat,
        }),
      )
      await settle()
    }

    expect(sequencer.blackout).toHaveBeenCalledTimes(1)
    expect(strobe.execute).toHaveBeenCalled()
    expect(strobe.execute.mock.invocationCallOrder[0]).toBeGreaterThan(
      sequencer.blackout.mock.invocationCallOrder[0],
    )
    expect(strobe.onStop).not.toHaveBeenCalled()
  })
})
