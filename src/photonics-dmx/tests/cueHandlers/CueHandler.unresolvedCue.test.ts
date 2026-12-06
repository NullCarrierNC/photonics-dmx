import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { CueHandler } from '../../cueHandlers/CueHandler'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../cues/registries/AudioCueRegistry'
import { NodeCueLoader } from '../../cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../cues/node/loader/EffectLoader'
import { CueStyle, type INetCue } from '../../cues/interfaces/INetCue'
import type { ICueGroup } from '../../cues/interfaces/INetCueGroup'
import { CueType, defaultCueData, type CueData } from '../../cues/types/cueTypes'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { ConfigStrobeType, FixtureTypes, type DmxRig, type RGBIO } from '../../types'
import { createMockLightingConfig } from '../helpers/testFixtures'
import { fakeLightingController } from '../helpers/fakeLightingController'
import { fakeSenderManager } from '../helpers/fakeSenderManager'
import { createSequencerHarness } from '../helpers/sequencerHarness'
import { shippedLibraries } from '../helpers/shippedLibraries'
import { OutputPacing } from '../../controllers/outputPacing'

jest.setTimeout(60_000)

const BUNDLED_NODE_DATA = path.resolve(__dirname, '../../../../resources/defaults/node-data')

const STROBE_CHANNEL = 5

type FakeCue = INetCue & {
  execute: jest.Mock<INetCue['execute']>
  onStop: jest.Mock<() => void>
}

function fakeCue(id: string, style: CueStyle = CueStyle.Primary): FakeCue {
  return {
    cueId: id,
    id,
    style,
    execute: jest.fn<INetCue['execute']>(async () => {}),
    onStop: jest.fn<() => void>(),
    retire: jest.fn<INetCue['retire']>(),
  }
}

function frame(lightingCue: CueType): CueData {
  return {
    ...defaultCueData,
    currentScene: 'Gameplay',
    trackMode: 'tracked',
    beatsPerMinute: 120,
    lightingCue,
  }
}

/** One front par with a hardware strobe channel and "Use as strobe" ticked. */
const STROBE_CHANNEL_RIG: DmxRig = {
  id: 'rig',
  name: 'Rig',
  active: true,
  config: {
    numLights: 1,
    lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
    strobeType: ConfigStrobeType.AllCapable,
    frontLights: [
      {
        id: 'par-1',
        fixtureId: 'tpl-1',
        position: 1,
        name: 'P1',
        label: 'P1',
        fixture: FixtureTypes.RGB,
        isStrobeEnabled: true,
        group: 'front',
        universe: 1,
        mount: 'floor',
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: STROBE_CHANNEL },
      },
    ],
    backLights: [],
    strobeLights: [],
  },
}

/** The value the publisher writes to the par's strobe channel for the slot `strobe` holds. */
function strobeChannelValue(strobe: StrobeStateManager): number | undefined {
  const sender = fakeSenderManager()
  const publisher = new DmxPublisher(sender, new LightStateManager(), strobe, {
    outputPacing: new OutputPacing(),
    faultHold: new OutputFaultHold(),
  })
  publisher.updateActiveRigs([STROBE_CHANNEL_RIG])
  const lit: RGBIO = {
    red: 255,
    green: 255,
    blue: 255,
    intensity: 255,
    opacity: 1,
    blendMode: 'replace',
  }
  publisher.publish(new Map([['par-1', lit]]))
  const calls = sender.send.mock.calls
  return (calls[calls.length - 1]![1] as Record<number, number>)[STROBE_CHANNEL]
}

describe('a cue type the registry resolves to nothing', () => {
  function setup(): {
    registry: CueRegistry
    handler: CueHandler
    strobe: StrobeStateManager
    cues: Record<'fastest' | 'slow' | 'sweep' | 'verse', FakeCue>
  } {
    const registry = CueRegistry.create()
    const cues = {
      fastest: fakeCue('fastest', CueStyle.Secondary),
      slow: fakeCue('slow', CueStyle.Secondary),
      sweep: fakeCue('sweep', CueStyle.Secondary),
      verse: fakeCue('verse'),
    }
    const group: ICueGroup = {
      id: 'sk',
      name: 'Stage Kit',
      cues: new Map<CueType, INetCue>([
        [CueType.Strobe_Fastest, cues.fastest],
        [CueType.Strobe_Slow, cues.slow],
        [CueType.Sweep, cues.sweep],
        [CueType.Verse, cues.verse],
      ]),
    }
    registry.registerGroup(group)
    registry.setEnabledGroups(['sk'])
    registry.setActiveGroups(['sk'])
    jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(null)
    const strobe = new StrobeStateManager()
    const handler = new CueHandler(
      new DmxLightManager(createMockLightingConfig()),
      fakeLightingController(),
      { registry, strobeState: strobe },
    )
    handler.setMotionEnabled(false)
    return { registry, handler, strobe, cues }
  }

  it('stops the running strobe and empties the strobe slot for an unticked speed', async () => {
    const { registry, handler, strobe, cues } = setup()
    await handler.handleCue(CueType.Strobe_Fastest, frame(CueType.Verse))
    expect(strobe.getActive()).toBe('fastest')
    expect(strobeChannelValue(strobe)).toBe(255)

    registry.setDisabledCues({ sk: [CueType.Strobe_Slow] })
    for (let i = 0; i < 5; i++) {
      await handler.handleCue(CueType.Strobe_Slow, frame(CueType.Verse))
    }

    expect(strobe.getActive()).toBeNull()
    expect(cues.fastest.onStop).toHaveBeenCalledTimes(1)
    expect(cues.slow.execute).toHaveBeenCalledTimes(0)
    expect(strobeChannelValue(strobe)).toBe(0)
    handler.shutdown()
  })

  it('stops the secondary overlay when its own cue type is unticked', async () => {
    const { registry, handler, cues } = setup()
    await handler.handleCue(CueType.Verse, frame(CueType.Verse))
    await handler.handleCue(CueType.Sweep, frame(CueType.Sweep))
    expect(cues.sweep.execute).toHaveBeenCalledTimes(1)

    registry.setDisabledCues({ sk: [CueType.Sweep] })
    await handler.handleCue(CueType.Sweep, frame(CueType.Sweep))

    expect(cues.sweep.onStop).toHaveBeenCalledTimes(1)
    expect(cues.verse.onStop).toHaveBeenCalledTimes(0)
    handler.shutdown()
  })

  it('keeps the secondary overlay through an unticked primary cue type', async () => {
    const { registry, handler, cues } = setup()
    await handler.handleCue(CueType.Sweep, frame(CueType.Sweep))

    registry.setDisabledCues({ sk: [CueType.Verse] })
    await handler.handleCue(CueType.Verse, frame(CueType.Verse))

    expect(cues.sweep.onStop).toHaveBeenCalledTimes(0)
    handler.shutdown()
  })
})

describe('an unticked strobe speed in the bundled stage kit libraries', () => {
  let baseDir: string
  let effectLoader: EffectLoader
  let loader: NodeCueLoader
  const registries = { yarg: CueRegistry.create(), rb3: CueRegistry.create() }

  beforeAll(async () => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unresolved-strobe-'))
    fs.cpSync(BUNDLED_NODE_DATA, path.join(baseDir, 'node-data'), { recursive: true })
    effectLoader = new EffectLoader({ baseDir, shipped: shippedLibraries() })
    await effectLoader.loadAll()
    loader = new NodeCueLoader({
      shipped: shippedLibraries(),
      baseDir,
      registries: { ...registries, audio: AudioCueRegistry.getInstance() },
      effectLoader,
      runtimeBroadcaster: { emit: () => {}, wants: () => false },
    })
    await loader.loadAll()
  })

  afterAll(async () => {
    await loader.dispose()
    await effectLoader.dispose()
    AudioCueRegistry.getInstance().reset()
    fs.rmSync(baseDir, { recursive: true, force: true })
  })

  it.each([
    ['yarg', 'yarg-stagekit'],
    ['rb3', 'rb3-stagekit'],
  ] as const)(
    '%s: stepping from Strobe_Fastest to an unticked Strobe_Slow empties the slot',
    async (domain, group) => {
      const registry = registries[domain]
      registry.setEnabledGroups([group])
      registry.setActiveGroups([group])
      registry.setStageKitGroup(group)
      registry.setDisabledCues({ [group]: [CueType.Strobe_Slow] })
      const harness = createSequencerHarness({ frontCount: 4, backCount: 4, strobeCount: 2 })
      const strobe = new StrobeStateManager()
      const handler = new CueHandler(harness.lightManager, harness.sequencer, {
        registry,
        strobeState: strobe,
      })
      handler.setMotionEnabled(false)
      try {
        for (let i = 0; i < 30; i++) {
          await handler.handleCue(CueType.Strobe_Fastest, frame(CueType.Verse))
          harness.advanceBy(33)
        }
        expect(strobe.getActive()).toBe('fastest')

        for (let i = 0; i < 30; i++) {
          await handler.handleCue(CueType.Strobe_Slow, frame(CueType.Verse))
          harness.advanceBy(33)
        }
        expect(strobe.getActive()).toBeNull()
        expect(strobeChannelValue(strobe)).toBe(0)
      } finally {
        handler.shutdown()
        harness.cleanup()
      }
    },
  )
})
