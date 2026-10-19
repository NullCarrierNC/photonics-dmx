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
import { isStrobeStyleCue } from '../../../photonics-dmx/processors/audioStrobeHelpers'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(120000)

const BUNDLED = path.resolve(__dirname, '../../../../resources/defaults')
const STROBE_CUE = 'audio-sk-strobe-fastest'

/** A is the strobe light, B a plain PAR beside it. */
const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: [
    { id: 'A', template: 'par', group: 'front', address: 1, strobe: true },
    { id: 'B', template: 'par', group: 'front', address: 5 },
  ],
}

async function loadStageKitAudio(): Promise<AudioCueRegistry> {
  const audio = AudioCueRegistry.getInstance()
  getCueRegistry('yarg').reset()
  getCueRegistry('rb3').reset()
  audio.reset()
  await new NodeCueLoader({
    baseDir: BUNDLED,
    registries: { yarg: getCueRegistry('yarg'), rb3: getCueRegistry('rb3'), audio },
    effectLoader: new EffectLoader({ baseDir: BUNDLED }),
    runtimeBroadcaster: noopRuntimeBroadcaster(),
  }).loadAll()
  audio.setEnabledGroups(['audio-stagekit'])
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
  })
}

/** Sends where light A shows white, as a strobe flash does, with Strobes Disabled. */
async function strobeWhitesWithStrobesDisabled(look: string): Promise<number> {
  const recording = await runWireScenario(
    {
      name: `audio-look-${look}`,
      rig,
      audioLibrary: 'audio-stagekit',
      outputRateHz: 44,
      steps: [
        { type: 'master', strobeOutputEnabled: false },
        { type: 'audio', cue: look, level: 0.6, bpm: 120, durationMs: 3000 },
      ],
    },
    mockAppData,
  )
  return recording.sends.filter((send) =>
    [2, 3, 4].every((channel) => (send.buffer[channel] ?? 0) > 200),
  ).length
}

describe('audio looks with Strobes Disabled', () => {
  let registry: AudioCueRegistry
  let config: ConfigurationManager

  beforeEach(async () => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-look-strobe-'))
    registry = await loadStageKitAudio()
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
