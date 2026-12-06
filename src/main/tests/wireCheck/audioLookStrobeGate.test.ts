import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import { AudioController } from '../../controllers/AudioController'
import { ChainFanout } from '../../controllers/ChainFanout'
import { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import { AudioCueRegistry } from '../../../photonics-dmx/cues/registries/AudioCueRegistry'
import { getCueRegistry } from '../../../photonics-dmx/cues/registries/cueRegistries'
import { NodeCueLoader } from '../../../photonics-dmx/cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../../photonics-dmx/cues/node/loader/EffectLoader'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import {
  isStrobeStyleCue,
  rollStrobeCueType,
} from '../../../photonics-dmx/processors/audioStrobeHelpers'
import { AudioCueProcessor } from '../../../photonics-dmx/processors/AudioCueProcessor'
import { audioStrobePeriodMs } from '../../../photonics-dmx/cues/types/audioCueTypes'
import { DEFAULT_AUDIO_CONFIG } from '../../../photonics-dmx/listeners/Audio/AudioConfig'
import type { AudioLightingData } from '../../../photonics-dmx/listeners/Audio/AudioTypes'
import { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { ManualTestClock } from '../../../photonics-dmx/tests/helpers/sequencerHarness'
import { createMockLightingConfig } from '../../../photonics-dmx/tests/helpers/testFixtures'
import { shippedLibraries } from '../../../photonics-dmx/tests/helpers/shippedLibraries'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(120000)

const BUNDLED = path.resolve(__dirname, '../../../../resources/defaults')
const STROBE_CUE = 'audio-sk-strobe-fastest'

const templates = [
  { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
]

/** A is the strobe light, B a plain PAR beside it. */
const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates,
  lights: [
    { id: 'A', template: 'par', group: 'front', address: 1, strobe: true },
    { id: 'B', template: 'par', group: 'front', address: 5 },
  ],
}

/** S sits in the strobe row only, F and K are plain PARs at the front and back. */
const dedicatedRig: WireScenario['rig'] = {
  strobeType: 'Dedicated',
  templates,
  lights: [
    { id: 'S', template: 'par', group: 'strobe', address: 1 },
    { id: 'F', template: 'par', group: 'front', address: 5 },
    { id: 'K', template: 'par', group: 'back', address: 9 },
  ],
}

async function loadAudioGroup(groupId: string): Promise<AudioCueRegistry> {
  const audio = AudioCueRegistry.getInstance()
  getCueRegistry('yarg').reset()
  getCueRegistry('rb3').reset()
  audio.reset()
  await new NodeCueLoader({
    shipped: shippedLibraries(),
    baseDir: BUNDLED,
    registries: { yarg: getCueRegistry('yarg'), rb3: getCueRegistry('rb3'), audio },
    effectLoader: new EffectLoader({ baseDir: BUNDLED, shipped: shippedLibraries() }),
    runtimeBroadcaster: noopRuntimeBroadcaster(),
  }).loadAll()
  audio.setEnabledGroups([groupId])
  return audio
}

function audioController(config: ConfigurationManager): AudioController {
  return new AudioController({
    getDmxLightManager: () => null,
    getEffectsController: () => null,
    getRigChains: () => [],
    getChainFanout: () => new ChainFanout(),
    config,
    sendToAllWindows: () => {},
    runtimeBroadcaster: noopRuntimeBroadcaster(),
    getLiveInput: () => null,
  })
}

/** Whether the light at `address` shows white in `send`, as a strobe flash does. */
function whiteAt(send: { buffer: Record<number, number> }, address: number): boolean {
  return [1, 2, 3].every((offset) => (send.buffer[address + offset] ?? 0) > 200)
}

/** Sends where light A shows white, as a strobe flash does, with Strobes Disabled. */
async function strobeWhitesWithStrobesDisabled(
  look: string,
  library = 'audio-stagekit',
): Promise<number> {
  const recording = await runWireScenario(
    {
      name: `audio-look-${look}`,
      rig,
      audioLibrary: library,
      outputRateHz: 44,
      steps: [
        { type: 'master', strobeOutputEnabled: false },
        { type: 'audio', cue: look, level: 0.6, bpm: 120, durationMs: 3000 },
      ],
    },
    mockAppData,
  )
  return recording.sends.filter((send) => whiteAt(send, 1)).length
}

/**
 * Sends where the front light at `frontAddress` shows white while the frames carry `strobe` over
 * `look` for two seconds on beats.
 */
async function strobeWhites(
  library: string,
  look: string,
  strobe: string,
  scenarioRig: WireScenario['rig'],
  frontAddress: number,
  strobeOutputEnabled: boolean,
): Promise<number> {
  const recording = await runWireScenario(
    {
      name: `audio-strobe-${strobe}-${frontAddress}-${strobeOutputEnabled}`,
      rig: scenarioRig,
      audioLibrary: library,
      outputRateHz: 44,
      steps: [
        { type: 'master', strobeOutputEnabled },
        { type: 'audio', cue: look, level: 0.6, bpm: 120, durationMs: 500 },
        { type: 'audio', cue: look, level: 0.6, bpm: 120, durationMs: 2000, strobe },
      ],
    },
    mockAppData,
  )
  return recording.sends.filter((send) => whiteAt(send, frontAddress)).length
}

/**
 * How long each flash of `strobe` held over `look` for three seconds at `bpm` shows white on light
 * A, in ms from its first white send to the next send that is not.
 */
async function flashLengths(
  library: string,
  look: string,
  strobe: string,
  outputRateHz: number,
  bpm = 120,
): Promise<number[]> {
  const recording = await runWireScenario(
    {
      name: `audio-flash-${strobe}-${outputRateHz}-${bpm}`,
      rig,
      audioLibrary: library,
      outputRateHz,
      steps: [
        { type: 'audio', cue: look, level: 0.6, bpm: 120, durationMs: 500 },
        { type: 'audio', cue: look, level: 0.6, bpm, durationMs: 3000, strobe },
        { type: 'audio', cue: look, level: 0.6, bpm: 0, durationMs: 500 },
      ],
    },
    mockAppData,
  )
  const lengths: number[] = []
  recording.sends.forEach((send, i) => {
    if (!whiteAt(send, 1) || (i > 0 && whiteAt(recording.sends[i - 1], 1))) return
    const off = recording.sends.slice(i).find((later) => !whiteAt(later, 1))
    lengths.push((off?.ms ?? recording.endMs) - send.ms)
  })
  return lengths
}

/** An audio processor with audio strobes on, playing `look` on one rig. */
function strobingProcessor(look: string): { processor: AudioCueProcessor; chain: RigChain } {
  const chain = new RigChain({
    outputPacing: new OutputPacing(),
    rigId: 'rig-a',
    config: createMockLightingConfig(),
    clock: new ManualTestClock(),
  })
  const fanout = new ChainFanout()
  fanout.setChains([chain])
  const processor = new AudioCueProcessor(
    fanout,
    noopRuntimeBroadcaster(),
    { ...DEFAULT_AUDIO_CONFIG, strobeEnabled: true, strobeTriggerThreshold: 0.5 },
    { preferredCueType: look },
  )
  processor.start()
  return { processor, chain }
}

function frameAt(energy: number): AudioLightingData {
  return { timestamp: Date.now(), overallLevel: energy, bpm: null, beatDetected: false, energy }
}

describe('audio looks with Strobes Disabled', () => {
  let registry: AudioCueRegistry
  let config: ConfigurationManager

  beforeEach(async () => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-look-strobe-'))
    registry = await loadAudioGroup('audio-stagekit')
    config = new ConfigurationManager()
  })

  afterEach(async () => {
    await config.settled()
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it('offers no strobe-style cue as an audio look', () => {
    expect(isStrobeStyleCue(registry, STROBE_CUE)).toBe(true)
    const looks = audioController(config).getAudioCueOptions()

    expect(looks.length).toBeGreaterThan(0)
    expect(looks.filter((look) => isStrobeStyleCue(registry, look.id))).toEqual([])
  })

  it('refuses a strobe-style cue as the audio look and keeps the stored pick', async () => {
    const stored = config.getPreference('activeAudioCueType')

    const result = audioController(config).setActiveAudioCueType(STROBE_CUE)
    await config.settled()

    expect(result).toEqual({ success: false, error: expect.any(String) })
    expect(config.getPreference('activeAudioCueType')).toBe(stored)
  })

  it('plays a stored strobe pick as a look that shows no strobe flash', async () => {
    await config.setPreference('activeAudioCueType', STROBE_CUE)
    const controller = audioController(config)
    const resolved = controller.getActiveAudioCueType()

    expect(await strobeWhitesWithStrobesDisabled(resolved)).toBe(0)
    expect(resolved).toBe(controller.getAudioCueOptions()[0]?.id)
  })
})

describe.each([
  ['audio-rock', 'audio-rock-arena-flash', 'audio-rock-power-chord'],
  ['audio-70s-light-organs', 'audio-70s-beat-strobe', 'audio-70s-three-band'],
])('the %s strobe %s', (library, strobe, firstLook) => {
  let registry: AudioCueRegistry
  let config: ConfigurationManager

  beforeEach(async () => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-group-strobe-'))
    registry = await loadAudioGroup(library)
    config = new ConfigurationManager()
  })

  afterEach(async () => {
    await config.settled()
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it('is offered as no audio look', () => {
    const looks = audioController(config).getAudioCueOptions()

    expect(looks.length).toBeGreaterThan(0)
    expect(looks.map((look) => look.id)).not.toContain(strobe)
  })

  it('is refused as the audio look', async () => {
    const result = audioController(config).setActiveAudioCueType(strobe)
    await config.settled()

    expect(result).toEqual({ success: false, error: expect.any(String) })
    expect(config.getPreference('activeAudioCueType')).not.toBe(strobe)
  })

  it('moves a stored pick to the first look of its group, which shows no strobe flash', async () => {
    await config.setPreference('activeAudioCueType', strobe)
    const resolved = audioController(config).getActiveAudioCueType()

    expect(resolved).toBe(firstLook)
    expect(await strobeWhitesWithStrobesDisabled(resolved, library)).toBe(0)
  })

  it('is the audio strobe its group rolls', () => {
    expect(rollStrobeCueType(registry)).toBe(strobe)
  })

  it('is raised by a loud passage and released by a quiet one', () => {
    let nowMs = 0
    const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => nowMs)
    const { processor, chain } = strobingProcessor(firstLook)
    try {
      processor.processAudioData(frameAt(0.9))
      const raised = processor.getEffectiveStrobeCueType()
      processor.processAudioData(frameAt(0.1))
      nowMs = audioStrobePeriodMs(strobe)
      processor.processAudioData(frameAt(0.1))

      expect(raised).toBe(strobe)
      expect(processor.getEffectiveStrobeCueType()).toBeNull()
    } finally {
      processor.shutdown()
      chain.dispose()
      nowSpy.mockRestore()
    }
  })

  it.each([44, 20, 15, 10])(
    'shows each flash for at least two sends at %i Hz',
    async (outputRateHz) => {
      const lengths = await flashLengths(library, firstLook, strobe, outputRateHz)

      expect(lengths.length).toBeGreaterThan(0)
      expect(Math.min(...lengths)).toBeGreaterThanOrEqual(2 * (1000 / outputRateHz))
    },
  )

  it.each([44, 20])('flashes on every beat held at 200 bpm and %i Hz', async (outputRateHz) => {
    expect(await flashLengths(library, firstLook, strobe, outputRateHz, 200)).toHaveLength(10)
  })

  it.each([
    ['strobe-enabled', rig, 1],
    ['dedicated', dedicatedRig, 5],
  ])(
    'flashes the front white on a rig with %s strobe lights, and only while strobes are enabled',
    async (_kind, scenarioRig, frontAddress) => {
      const whites = (enabled: boolean): Promise<number> =>
        strobeWhites(library, firstLook, strobe, scenarioRig, frontAddress, enabled)

      expect(await whites(true)).toBeGreaterThan(0)
      expect(await whites(false)).toBe(0)
    },
  )
})
