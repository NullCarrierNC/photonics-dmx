import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { performance } from 'perf_hooks'
import { AudioCueHandler } from '../../cueHandlers/AudioCueHandler'
import { RigChain } from '../../controllers/RigChain'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { OutputPacing, firstFlashMs } from '../../controllers/outputPacing'
import { NodeCueLoader } from '../../cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../cues/node/loader/EffectLoader'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../cues/registries/AudioCueRegistry'
import { DEFAULT_AUDIO_CONFIG } from '../../listeners/Audio/AudioConfig'
import type { AudioLightingData } from '../../listeners/Audio/AudioTypes'
import { noopRuntimeBroadcaster } from '../../runtime/broadcaster'
import { ConfigStrobeType } from '../../types'
import { ManualTestClock } from '../helpers/sequencerHarness'
import { createMockLightingConfig, rgbLight } from '../helpers/testFixtures'
import { shippedLibraries } from '../helpers/shippedLibraries'

jest.setTimeout(60_000)

const BUNDLED_NODE_DATA = path.resolve(__dirname, '../../../../resources/defaults/node-data')
const FRAME_MS = 1000 / 60

describe('an audio strobe raised for one frame at 20 Hz output', () => {
  let baseDir: string
  let loader: NodeCueLoader
  let effectLoader: EffectLoader

  beforeAll(async () => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-strobe-cue-'))
    fs.cpSync(BUNDLED_NODE_DATA, path.join(baseDir, 'node-data'), { recursive: true })
    AudioCueRegistry.getInstance().reset()
    effectLoader = new EffectLoader({ baseDir, shipped: shippedLibraries() })
    await effectLoader.loadAll()
    loader = new NodeCueLoader({
      shipped: shippedLibraries(),
      baseDir,
      registries: {
        yarg: CueRegistry.create(),
        rb3: CueRegistry.create(),
        audio: AudioCueRegistry.getInstance(),
      },
      effectLoader,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })
    await loader.loadAll()
  })

  afterAll(async () => {
    await loader.dispose()
    await effectLoader.dispose()
    AudioCueRegistry.getInstance().reset()
    fs.rmSync(baseDir, { recursive: true, force: true })
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  /**
   * How long the strobe rig's light shows white for `strobe` raised one frame on a beat, and how
   * long the strobe slot holds it, with a rig of no strobe lights beside it when `plain` is set.
   */
  async function oneFrameStrobe(
    strobe: string,
    plain: boolean,
  ): Promise<{ whiteMs: number; slotMs: number }> {
    jest.useFakeTimers({ doNotFake: ['performance'] })
    const outputPacing = new OutputPacing()
    outputPacing.setPublisherRateHz(20)
    let now = 1
    jest.spyOn(performance, 'now').mockImplementation(() => now)
    for (const level of ['log', 'info', 'warn', 'error'] as const) {
      jest.spyOn(console, level).mockImplementation(() => {})
    }
    const clock = new ManualTestClock(10)
    const strobeLight = rgbLight({ id: 'a1', position: 1, isStrobeEnabled: true })
    const chains = [
      new RigChain({
        rigId: 'rig-a',
        clock,
        outputPacing,
        config: createMockLightingConfig({
          numLights: 1,
          strobeType: ConfigStrobeType.AllCapable,
          frontLights: [strobeLight],
          backLights: [],
          strobeLights: [strobeLight],
        }),
      }),
    ]
    if (plain) {
      chains.push(
        new RigChain({
          rigId: 'rig-b',
          clock,
          outputPacing,
          isPrimary: false,
          config: createMockLightingConfig({
            numLights: 1,
            frontLights: [rgbLight({ id: 'b1', position: 1 })],
            backLights: [],
            strobeLights: [],
          }),
        }),
      )
    }
    const strobeState = new StrobeStateManager()
    const handlers = chains.map(
      (chain) => new AudioCueHandler(chain.dmxLightManager, chain.sequencer, { strobeState }),
    )
    const white = (): boolean => {
      const state = chains[0].lightStateManager.getLightState('a1')
      return !!state && state.red > 200 && state.green > 200 && state.blue > 200
    }

    let whiteMs = 0
    let slotMs = 0
    for (let frame = 0; frame < 30; frame++) {
      const beat = frame === 0
      const data: AudioLightingData = {
        timestamp: now,
        overallLevel: 0.6,
        bpm: 120,
        beatDetected: beat,
        energy: 0.6,
      }
      const token = {}
      await Promise.all(
        handlers.map((handler) =>
          handler.handleAudioData(
            data,
            DEFAULT_AUDIO_CONFIG,
            { primary: 'audio-sk-cool-auto', strobe: beat ? strobe : null },
            DEFAULT_AUDIO_CONFIG.bands.length,
            token,
          ),
        ),
      )
      if (beat) chains.forEach((chain) => chain.sequencer.onBeat())
      for (let ms = 0; ms < FRAME_MS; ms++) {
        now += 1
        await jest.advanceTimersByTimeAsync(1)
        if (now % 10 === 0) clock.tick(10)
        if (white()) whiteMs += 1
        if (strobeState.getActive() !== null) slotMs += 1
      }
    }
    handlers.forEach((handler) => handler.destroy())
    chains.forEach((chain) => chain.dispose())
    jest.useRealTimers()
    jest.restoreAllMocks()
    return { whiteMs, slotMs }
  }

  it("keeps the strobe rig's first flash whole beside a rig that lights nothing", async () => {
    const alone = await oneFrameStrobe('audio-sk-strobe-medium', false)
    const shared = await oneFrameStrobe('audio-sk-strobe-medium', true)

    expect(alone.whiteMs).toBeGreaterThan(0)
    expect(shared.whiteMs).toBe(alone.whiteMs)
  })

  it('keeps the strobe slot as long as alone beside a rig that lights nothing', async () => {
    const alone = await oneFrameStrobe('audio-sk-strobe-medium', false)
    const shared = await oneFrameStrobe('audio-sk-strobe-medium', true)

    expect(alone.slotMs).toBeGreaterThan(0)
    expect(shared.slotMs).toBe(alone.slotMs)
  })

  it('shows a flash that fades in for the first flash hold once it reaches its level', async () => {
    const { whiteMs } = await oneFrameStrobe('audio-sk-strobe-slow', false)

    expect(whiteMs).toBeGreaterThanOrEqual(firstFlashMs(10, 20) - 1)
  })
})
