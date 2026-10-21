import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../../../cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../../../cues/node/loader/EffectLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { getCueRegistry } from '../../../../cues/registries/cueRegistries'
import { CueHandler } from '../../../../cueHandlers/CueHandler'
import { CueType, defaultCueData, type CueData } from '../../../../cues/types/cueTypes'
import { RENDERER_RECEIVE } from '../../../../../shared/ipcChannels'
import { createSequencerHarness } from '../../../helpers/sequencerHarness'
import { shippedLibraries } from '../../../helpers/shippedLibraries'

jest.setTimeout(60_000)

const BUNDLED_NODE_DATA = path.resolve(__dirname, '../../../../../../resources/defaults/node-data')

describe('node execution messages from a running bundled cue', () => {
  let baseDir: string
  let effectLoader: EffectLoader
  let loader: NodeCueLoader
  let wanted = false
  let messages = 0

  beforeAll(async () => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-execution-traffic-'))
    fs.cpSync(BUNDLED_NODE_DATA, path.join(baseDir, 'node-data'), { recursive: true })
    const rb3 = getCueRegistry('rb3')
    rb3.reset()
    effectLoader = new EffectLoader({ baseDir, shipped: shippedLibraries() })
    await effectLoader.loadAll()
    loader = new NodeCueLoader({
      shipped: shippedLibraries(),
      baseDir,
      registries: { yarg: CueRegistry.getInstance(), rb3, audio: AudioCueRegistry.getInstance() },
      effectLoader,
      runtimeBroadcaster: {
        emit: (channel) => {
          if (channel === RENDERER_RECEIVE.NODE_EXECUTION) messages++
        },
        wants: (channel) => channel !== RENDERER_RECEIVE.NODE_EXECUTION || wanted,
      },
    })
    await loader.loadAll()
  })

  afterAll(async () => {
    await loader.dispose()
    await effectLoader.dispose()
    getCueRegistry('rb3').reset()
    fs.rmSync(baseDir, { recursive: true, force: true })
  })

  /** Node execution messages from one second of RB3 frames of `library` on a 16-light rig. */
  async function messagesFromOneSecond(library: string): Promise<number> {
    messages = 0
    const harness = createSequencerHarness({ frontCount: 8, backCount: 8 })
    const handler = new CueHandler(harness.lightManager, harness.sequencer, {
      registry: getCueRegistry('rb3'),
    })
    try {
      const banks = [0x0f, 0xf0, 0xaa, 0x55, 0xff, 0x00]
      for (let frame = 0; frame < 30; frame++) {
        const red = banks[Math.floor(frame / 5) % banks.length]
        const data: CueData = {
          ...defaultCueData,
          currentScene: 'Gameplay',
          lightingCue: CueType.RB3,
          ledBanks: { red, green: 0, blue: 0, yellow: 0 },
          ledColor: red ? 'red' : 'off',
          trackMode: 'simulated',
          simulationCueGroup: library,
        }
        await handler.handleCue(CueType.RB3, data)
        harness.advanceBy(33)
      }
    } finally {
      handler.shutdown()
      harness.cleanup()
    }
    return messages
  }

  it('sends none while nothing watches', async () => {
    wanted = false
    expect(await messagesFromOneSecond('rb3-bloom')).toBe(0)
  })

  it('sends them while something watches', async () => {
    wanted = true
    expect(await messagesFromOneSecond('rb3-bloom')).toBeGreaterThan(0)
  })
})
