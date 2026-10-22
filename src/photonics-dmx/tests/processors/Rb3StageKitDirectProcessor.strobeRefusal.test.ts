import { EventEmitter } from 'events'
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { performance } from 'perf_hooks'
import { ChainFanout } from '../../controllers/ChainFanout'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { RigChain } from '../../controllers/RigChain'
import { Rb3RightChannel, type StageKitData } from '../../listeners/RB3/rb3eTypes'
import { Rb3StageKitDirectProcessor } from '../../processors/Rb3StageKitDirectProcessor'
import { ConfigStrobeType, type LightingConfiguration } from '../../types'
import { ManualTestClock } from '../helpers/sequencerHarness'
import { createMockLightingConfig, rgbLight } from '../helpers/testFixtures'
import { OutputPacing } from '../../controllers/outputPacing'

const WATCHDOG_MS = 1000

function rig(): LightingConfiguration {
  const lights = [1, 2, 3, 4].map((n) =>
    rgbLight({
      id: `par-${n}`,
      position: n,
      isStrobeEnabled: true,
      channels: { masterDimmer: n * 10 + 1, red: n * 10 + 2, green: n * 10 + 3, blue: n * 10 + 4 },
    }),
  )
  return createMockLightingConfig({
    numLights: 4,
    strobeType: ConfigStrobeType.AllCapable,
    frontLights: lights,
    backLights: [],
    strobeLights: lights,
  })
}

afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

describe('Rb3StageKitDirectProcessor with Strobes Disabled through a silent console', () => {
  it('keeps a refused strobe off once strobes are back on and reports no cut', async () => {
    jest.useFakeTimers({ doNotFake: ['performance'] })
    let now = 1
    jest.spyOn(performance, 'now').mockImplementation(() => now)
    const warnings: string[] = []
    jest.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
      warnings.push(args.map(String).join(' '))
    })
    for (const level of ['log', 'info', 'error', 'debug'] as const) {
      jest.spyOn(console, level).mockImplementation(() => {})
    }
    const clock = new ManualTestClock(10)
    const chain = new RigChain({
      outputPacing: new OutputPacing(),
      rigId: 'rig',
      config: rig(),
      clock,
    })
    const masterOutput = new MasterOutputState()
    const fanout = new ChainFanout(masterOutput)
    fanout.setChains([chain])
    const processor = new Rb3StageKitDirectProcessor(fanout, {
      stageKitConfig: { strobeWatchdogMs: WATCHDOG_MS },
    })
    const listener = new EventEmitter()
    processor.startListening(listener)
    const advance = async (ms: number): Promise<void> => {
      for (let i = 0; i < ms; i++) {
        now += 1
        await jest.advanceTimersByTimeAsync(1)
        if (now % 10 === 0) clock.tick(10)
      }
    }
    const fastStrobeFor = async (ms: number): Promise<void> => {
      for (let t = 0; t < ms; t += 33) {
        const packet: StageKitData = {
          positions: [],
          color: 'off',
          fog: false,
          leftChannel: 0,
          rightChannel: Rb3RightChannel.StrobeFast,
          timestamp: now,
          strobeEffect: 'fast',
        }
        listener.emit('rb3e:packet')
        listener.emit('stagekit:data', packet)
        await advance(33)
      }
    }
    try {
      listener.emit('rb3e:gameState', {
        gameState: 'InGame',
        platform: 'RB3E',
        timestamp: now,
        cueData: null,
      })
      await advance(50)
      masterOutput.setStrobeOutputEnabled(false)
      await fastStrobeFor(300)
      await advance(WATCHDOG_MS + 600)
      masterOutput.setStrobeOutputEnabled(true)
      await fastStrobeFor(200)

      expect(fanout.strobeState.getActive()).toBeNull()
      expect(warnings.filter((line) => line.includes('outlived'))).toEqual([])
    } finally {
      processor.destroy()
      chain.dispose()
    }
  })
})
