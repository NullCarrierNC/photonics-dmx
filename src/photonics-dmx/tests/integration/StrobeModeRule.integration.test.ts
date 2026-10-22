import fs from 'fs'
import path from 'path'
import { performance } from 'perf_hooks'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { validateYargNodeCueFile } from '../../cues/node/schema/validation'
import { NodeCueCompiler } from '../../cues/node/compiler/NodeCueCompiler'
import { LightingNodeCue } from '../../cues/node/runtime/LightingNodeCue'
import { createMockCueData } from '../../../main/ipc/mockCueData'
import { CueType } from '../../cues/types/cueTypes'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { CueHandler } from '../../cueHandlers/CueHandler'
import { getEffectSingleColor } from '../../effects/effectSingleColor'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { Sequencer } from '../../controllers/sequencer/Sequencer'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { LightTransitionController } from '../../controllers/sequencer/LightTransitionController'
import { Rb3StageKitRigProcessor } from '../../processors/Rb3StageKitRigProcessor'
import { DEFAULT_STAGEKIT_CONFIG } from '../../listeners/RB3/StageKitTypes'
import {
  ConfigStrobeType,
  type DmxLight,
  type LightingConfiguration,
  type RGBIO,
} from '../../types'
import { buildRigConfigForSave } from '../../../renderer/src/pages/LightsLayout/lightsLayoutHelpers'
import { ManualTestClock } from '../helpers/sequencerHarness'
import {
  fakeLightingController,
  type FakeLightingController,
} from '../helpers/fakeLightingController'
import { fakeSenderManager } from '../helpers/fakeSenderManager'
import { loadCoreEffectRegistry } from '../helpers/effectRegistry'
import {
  createMockLightingConfig,
  rgbLight,
  rgbMovingHeadLight,
  strobeLight,
} from '../helpers/testFixtures'
import { OutputPacing } from '../../controllers/outputPacing'

jest.setTimeout(30_000)

const NODE_DATA = path.join(__dirname, '../../../../resources/defaults/node-data')

/** "Use as strobe" with a hardware strobe channel on 5. */
const CHANNEL_PAR = rgbLight({
  id: 'channel-par',
  position: 1,
  isStrobeEnabled: true,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
})
/** "Use as strobe" with no strobe channel. */
const RGB_PAR = rgbLight({
  id: 'rgb-par',
  position: 2,
  isStrobeEnabled: true,
  channels: { masterDimmer: 11, red: 12, green: 13, blue: 14 },
})
/** Unmarked, with a strobe channel on 25. */
const PLAIN_PAR = rgbLight({
  id: 'plain-par',
  position: 3,
  isStrobeEnabled: false,
  channels: { masterDimmer: 21, red: 22, green: 23, blue: 24, strobeChannel: 25 },
})
/** Unmarked, with no strobe channel. A Stage Kit rig needs four lights. */
const SPARE_PAR = rgbLight({
  id: 'spare-par',
  position: 4,
  isStrobeEnabled: false,
  channels: { masterDimmer: 51, red: 52, green: 53, blue: 54 },
})
/** A physical strobe fixture whose stored "Use as strobe" is off. */
const PHYSICAL = strobeLight({
  id: 'physical-strobe',
  position: 5,
  isStrobeEnabled: false,
  channels: { masterDimmer: 31, strobeChannel: 32 },
})

const PARS = [CHANNEL_PAR, RGB_PAR, PLAIN_PAR, SPARE_PAR]
const MODES = [ConfigStrobeType.None, ConfigStrobeType.Dedicated, ConfigStrobeType.AllCapable]

/**
 * The config the lights editor saves in each strobe mode, from its own save function. Only
 * Dedicated mode keeps a strobe row, so elsewhere the physical strobe sits in the front row. The
 * save gives every light a fresh id, which is mapped back to the canvas id the assertions name.
 */
function savedConfig(strobeType: ConfigStrobeType): LightingConfiguration {
  const dedicated = strobeType === ConfigStrobeType.Dedicated
  const canvas: DmxLight[] = [...PARS, { ...PHYSICAL, group: dedicated ? 'strobe' : 'front' }]
  const saved = buildRigConfigForSave(
    canvas,
    strobeType,
    dedicated ? PARS.length : canvas.length,
    'two-rows',
  )
  const canvasId = (light: DmxLight): DmxLight => ({
    ...light,
    id: canvas.find((placed) => placed.position === light.position)!.id,
  })
  return {
    ...saved,
    frontLights: saved.frontLights.map(canvasId),
    backLights: saved.backLights.map(canvasId),
    strobeLights: saved.strobeLights.map(canvasId),
  }
}

function strobeFastestCue(): LightingNodeCue {
  const file = validateYargNodeCueFile(
    JSON.parse(fs.readFileSync(path.join(NODE_DATA, 'cues/yarg/yarg-stagekit.json'), 'utf8')),
  )
  if (!file.valid) throw new Error('yarg-stagekit failed validation')
  const def = file.data.cues.find(
    (cue) => cue.kind === 'lighting' && cue.cueType === CueType.Strobe_Fastest,
  )
  if (!def) throw new Error('yarg-stagekit has no Strobe_Fastest')
  return new LightingNodeCue(
    'yarg-stagekit',
    NodeCueCompiler.compileCue(def, 'yarg'),
    loadCoreEffectRegistry(['effect-flash-color']),
    { emit: () => {} },
  )
}

/**
 * Every DMX frame the publisher sends while the input holds Strobe_Fastest over a blue look on the
 * pars, with the cue run by a real handler, registry and strobe slot.
 */
async function framesUnderStrobe(
  config: LightingConfiguration,
  strobesEnabled = true,
): Promise<Array<Record<number, number>>> {
  const clock = new ManualTestClock(10)
  const now = jest.spyOn(performance, 'now').mockImplementation(() => clock.getCurrentTimeMs())
  const masterOutput = new MasterOutputState()
  masterOutput.setStrobeOutputEnabled(strobesEnabled)
  const lightManager = new DmxLightManager(config)
  const lightStateManager = new LightStateManager()
  const sequencer = new Sequencer(
    new LightTransitionController(lightStateManager),
    clock,
    '',
    new OutputPacing(),
  )
  const sender = fakeSenderManager()
  const strobe = new StrobeStateManager(masterOutput)
  const publisher = new DmxPublisher(sender, null, strobe, {
    outputPacing: new OutputPacing(),
    faultHold: new OutputFaultHold(),
    masterOutput,
  })
  publisher.updateActiveRigs([{ id: 'rig', name: 'Rig', active: true, config }])
  const registry = CueRegistry.create()
  registry.registerGroup({
    id: 'sk',
    name: 'Stage Kit',
    cues: new Map([[CueType.Strobe_Fastest, strobeFastestCue()]]),
  })
  registry.setEnabledGroups(['sk'])
  registry.setActiveGroups(['sk'])
  const handler = new CueHandler(lightManager, sequencer, { registry, strobeState: strobe })
  handler.setMotionEnabled(false)
  const parIds = new Set(PARS.map((light) => light.id))
  const ids = [...lightManager.getAllDmxLights().keys()]
  try {
    sequencer.setEffect(
      'look',
      getEffectSingleColor({
        color: { red: 0, green: 0, blue: 255, intensity: 255, opacity: 1, blendMode: 'replace' },
        duration: 0,
        lights: lightManager.getLights(['front'], ['all']).filter((light) => parIds.has(light.id)),
        layer: 0,
      }),
      true,
    )
    clock.tick(50)
    const data = {
      ...createMockCueData({ venueSize: 'Small', bpm: 120 }),
      trackMode: 'tracked' as const,
      cueStartTime: 0,
    }
    const frames: Array<Record<number, number>> = []
    for (let t = 0; t < 600; t += 10) {
      // The input dispatches a held strobe every frame, about 30 a second.
      if (t % 30 === 0) await handler.handleCue(CueType.Strobe_Fastest, data)
      clock.tick(10)
      const states = new Map<string, RGBIO>()
      for (const id of ids) {
        const state = lightStateManager.getLightState(id)
        if (state) states.set(id, state)
      }
      publisher.publish(states)
      const calls = sender.send.mock.calls
      frames.push({ ...calls[calls.length - 1]![1] })
    }
    return frames
  } finally {
    handler.shutdown()
    sequencer.shutdown()
    now.mockRestore()
  }
}

/** How many times the values on `channels` change from one frame to the next. */
function changes(frames: Array<Record<number, number>>, channels: number[]): number {
  const seen = frames.map((frame) => channels.map((channel) => frame[channel] ?? 0).join(','))
  return seen.filter((value, index) => index > 0 && value !== seen[index - 1]).length
}

/** The output each light shows: chopping its own channel, flashing, or holding its look. */
function outputs(sent: Array<Record<number, number>>): Record<string, string> {
  const chops = sent.every((frame) => frame[5] === 255) && changes(sent, [1, 2, 3, 4]) <= 1
  const steady = (channels: number[]): boolean => changes(sent, channels) === 0
  const flashes = (channels: number[]): boolean => changes(sent, channels) >= 4
  const label = (channels: number[]): string =>
    flashes(channels) ? 'flashes' : steady(channels) ? 'holds' : 'unclear'
  return {
    [CHANNEL_PAR.id]: chops ? 'chops' : steady([1, 2, 3, 4, 5]) ? 'holds' : 'unclear',
    [RGB_PAR.id]: label([11, 12, 13, 14]),
    [PLAIN_PAR.id]: label([21, 22, 23, 24, 25]),
    [PHYSICAL.id]: label([31, 32]),
  }
}

describe('a strobe cue on a rig saved in each strobe mode', () => {
  it.each([
    [
      ConfigStrobeType.None,
      {
        'channel-par': 'holds',
        'rgb-par': 'holds',
        'plain-par': 'holds',
        'physical-strobe': 'holds',
      },
    ],
    [
      ConfigStrobeType.Dedicated,
      {
        'channel-par': 'holds',
        'rgb-par': 'holds',
        'plain-par': 'holds',
        'physical-strobe': 'flashes',
      },
    ],
    [
      ConfigStrobeType.AllCapable,
      {
        'channel-par': 'chops',
        'rgb-par': 'flashes',
        'plain-par': 'holds',
        'physical-strobe': 'flashes',
      },
    ],
  ])('drives exactly the lights the %s mode strobes', async (mode, expected) => {
    expect(outputs(await framesUnderStrobe(savedConfig(mode)))).toEqual(expected)
  })

  it.each(MODES)('strobes nothing on a %s rig while Strobes Disabled', async (mode) => {
    expect(outputs(await framesUnderStrobe(savedConfig(mode), false))).toEqual({
      'channel-par': 'holds',
      'rgb-par': 'holds',
      'plain-par': 'holds',
      'physical-strobe': 'holds',
    })
  })
})

describe.each([
  [ConfigStrobeType.None, []],
  [ConfigStrobeType.Dedicated, ['physical-strobe']],
  [ConfigStrobeType.AllCapable, ['rgb-par', 'physical-strobe']],
])('an RB3 strobe on a rig saved in %s mode', (mode, flashing) => {
  let sequencer: FakeLightingController
  let processor: Rb3StageKitRigProcessor

  beforeEach(() => {
    jest.useFakeTimers()
    sequencer = fakeLightingController()
    processor = new Rb3StageKitRigProcessor(
      'rig',
      new DmxLightManager(savedConfig(mode)),
      sequencer,
      DEFAULT_STAGEKIT_CONFIG,
    )
    processor.applyStrobeEffect('slow')
    jest.advanceTimersByTime(1000)
  })

  afterEach(() => {
    processor.dispose()
    jest.useRealTimers()
  })

  it('flashes exactly the lights the mode strobes', () => {
    const written = new Set(
      sequencer.setState.mock.calls.flatMap(([lights]) => lights.map((light) => light.id)),
    )
    expect([...written].sort()).toEqual([...flashing].sort())
  })
})

/** An RGB par in the Dedicated strobe row, with "Use as strobe" left off. */
const ROW_PAR = rgbLight({
  id: 'row-par',
  position: 6,
  group: 'strobe',
  isStrobeEnabled: false,
  channels: { masterDimmer: 61, red: 62, green: 63, blue: 64 },
})
/** An RGB par with a hardware strobe channel on 75 in the Dedicated strobe row. */
const ROW_CHANNEL_PAR = rgbLight({
  id: 'row-channel-par',
  position: 7,
  group: 'strobe',
  isStrobeEnabled: true,
  channels: { masterDimmer: 71, red: 72, green: 73, blue: 74, strobeChannel: 75 },
})
/** A moving head in the Dedicated strobe row. */
const ROW_HEAD = rgbMovingHeadLight({
  id: 'row-head',
  position: 8,
  group: 'strobe',
  isStrobeEnabled: false,
  channels: { masterDimmer: 81, red: 82, green: 83, blue: 84, pan: 85, tilt: 86 },
})

/** A Dedicated rig as the editor saves it, with every kind of light in its strobe row. */
function anyLightStrobeRow(): LightingConfiguration {
  return createMockLightingConfig({
    numLights: PARS.length,
    strobeType: ConfigStrobeType.Dedicated,
    frontLights: PARS,
    backLights: [],
    strobeLights: [ROW_PAR, ROW_CHANNEL_PAR, ROW_HEAD],
  })
}

/** Whether a light shows full white on some frames and is dark on others. */
function flashesFromDark(sent: Array<Record<number, number>>, channels: number[]): boolean {
  const lit = sent.filter((frame) => channels.every((channel) => frame[channel] === 255))
  const dark = sent.filter((frame) => channels.every((channel) => (frame[channel] ?? 0) === 0))
  return changes(sent, channels) >= 4 && lit.length > 0 && dark.length > 0
}

describe('a strobe cue on a Dedicated rig with any light in its strobe row', () => {
  it('flashes a strobe-row RGB par and moving head with the cue colour, dark between flashes', async () => {
    const sent = await framesUnderStrobe(anyLightStrobeRow())
    expect(flashesFromDark(sent, [61, 62, 63, 64])).toBe(true)
    expect(flashesFromDark(sent, [81, 82, 83, 84])).toBe(true)
  })

  it('chops a strobe-row light with a strobe channel and holds its colour', async () => {
    const sent = await framesUnderStrobe(anyLightStrobeRow())
    expect(sent.every((frame) => frame[75] === 255)).toBe(true)
    expect(changes(sent, [71, 72, 73, 74])).toBeLessThanOrEqual(1)
    expect(sent.at(-1)![72]).toBe(255)
  })

  it('leaves the front pars marked "Use as strobe" on their look', async () => {
    const sent = await framesUnderStrobe(anyLightStrobeRow())
    expect(changes(sent, [1, 2, 3, 4, 5])).toBe(0)
    expect(changes(sent, [11, 12, 13, 14])).toBe(0)
    expect(sent.at(-1)![5]).toBe(0)
  })

  it('keeps the whole strobe row dark while Strobes Disabled', async () => {
    const sent = await framesUnderStrobe(anyLightStrobeRow(), false)
    const row = [61, 62, 63, 64, 71, 72, 73, 74, 75, 81, 82, 83, 84]
    expect(sent.every((frame) => row.every((channel) => (frame[channel] ?? 0) === 0))).toBe(true)
  })

  describe('through the RB3 processor', () => {
    let sequencer: FakeLightingController
    let processor: Rb3StageKitRigProcessor

    beforeEach(() => {
      jest.useFakeTimers()
      sequencer = fakeLightingController()
      processor = new Rb3StageKitRigProcessor(
        'rig',
        new DmxLightManager(anyLightStrobeRow()),
        sequencer,
        DEFAULT_STAGEKIT_CONFIG,
      )
      processor.applyStrobeEffect('slow')
      jest.advanceTimersByTime(1000)
    })

    afterEach(() => {
      processor.dispose()
      jest.useRealTimers()
    })

    /** The intensities the strobe wrote to `id`. */
    const levels = (id: string): number[] =>
      sequencer.setState.mock.calls
        .filter(([lights]) => lights.some((light) => light.id === id))
        .map(([, color]) => color.intensity)

    it('flashes the strobe-row lights, holds the one that chops, and leaves the front alone', () => {
      expect(new Set(levels(ROW_PAR.id))).toEqual(new Set([255, 0]))
      expect(new Set(levels(ROW_HEAD.id))).toEqual(new Set([255, 0]))
      expect(levels(ROW_CHANNEL_PAR.id)).toEqual([255])
      expect(levels(CHANNEL_PAR.id)).toEqual([])
      expect(levels(RGB_PAR.id)).toEqual([])
    })
  })
})
