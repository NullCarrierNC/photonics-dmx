import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { performance } from 'perf_hooks'
import { CueHandler } from '../../cueHandlers/CueHandler'
import { RigChain } from '../../controllers/RigChain'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { OutputPacing } from '../../controllers/outputPacing'
import { NodeCueLoader } from '../../cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../cues/node/loader/EffectLoader'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../cues/registries/AudioCueRegistry'
import { CueType, defaultCueData, type CueData } from '../../cues/types/cueTypes'
import { noopRuntimeBroadcaster } from '../../runtime/broadcaster'
import { ConfigStrobeType } from '../../types'
import { ManualTestClock } from '../helpers/sequencerHarness'
import { createMockLightingConfig, rgbLight } from '../helpers/testFixtures'
import { shippedLibraries } from '../helpers/shippedLibraries'

jest.setTimeout(60_000)

const BUNDLED_NODE_DATA = path.resolve(__dirname, '../../../../resources/defaults/node-data')
const FRAME_MS = 1000 / 60
/** Frames of Strobe_Fast before the Strobe_Off, which lands in the strobe rig's second flash. */
const STROBE_FRAMES = 10

describe('a YARG strobe stopped mid-flash at 44 Hz output', () => {
  let baseDir: string
  let loader: NodeCueLoader
  let effectLoader: EffectLoader
  let registry: CueRegistry

  beforeAll(async () => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'net-strobe-hold-'))
    fs.cpSync(BUNDLED_NODE_DATA, path.join(baseDir, 'node-data'), { recursive: true })
    registry = CueRegistry.create()
    effectLoader = new EffectLoader({ baseDir, shipped: shippedLibraries() })
    await effectLoader.loadAll()
    loader = new NodeCueLoader({
      shipped: shippedLibraries(),
      baseDir,
      registries: {
        yarg: registry,
        rb3: CueRegistry.create(),
        audio: AudioCueRegistry.getInstance(),
      },
      effectLoader,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })
    await loader.loadAll()
    registry.setEnabledGroups(['yarg-stagekit'])
    registry.setActiveGroups(['yarg-stagekit'])
    registry.setStageKitGroup('yarg-stagekit')
  })

  afterAll(async () => {
    await loader.dispose()
    await effectLoader.dispose()
    fs.rmSync(baseDir, { recursive: true, force: true })
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  /**
   * How long the strobe rig's light shows white for a held Strobe_Fast followed by a Strobe_Off, and
   * how long the strobe slot holds it, with a rig of no strobe lights beside it when `plain` is set.
   */
  async function strobeThenOff(plain: boolean): Promise<{ whiteMs: number; slotMs: number }> {
    jest.useFakeTimers({ doNotFake: ['performance'] })
    const outputPacing = new OutputPacing()
    outputPacing.setPublisherRateHz(44)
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
    const handlers = chains.map((chain) => {
      const handler = new CueHandler(chain.dmxLightManager, chain.sequencer, {
        registry,
        strobeState,
      })
      handler.setMotionEnabled(false)
      return handler
    })
    const white = (): boolean => {
      const state = chains[0].lightStateManager.getLightState('a1')
      return !!state && state.red > 200 && state.green > 200 && state.blue > 200
    }

    let whiteMs = 0
    let slotMs = 0
    for (let frame = 0; frame < STROBE_FRAMES + 20; frame++) {
      const cueType = frame < STROBE_FRAMES ? CueType.Strobe_Fast : CueType.Strobe_Off
      const data: CueData = {
        ...defaultCueData,
        currentScene: 'Gameplay',
        trackMode: 'tracked',
        lightingCue: CueType.Default,
        strobeState: cueType,
        beatsPerMinute: 120,
      }
      const token = {}
      await Promise.all(handlers.map((handler) => handler.handleCue(cueType, data, token)))
      for (let ms = 0; ms < FRAME_MS; ms++) {
        now += 1
        await jest.advanceTimersByTimeAsync(1)
        if (now % 10 === 0) clock.tick(10)
        if (white()) whiteMs += 1
        if (strobeState.getActive() !== null) slotMs += 1
      }
    }
    handlers.forEach((handler) => handler.shutdown())
    chains.forEach((chain) => chain.dispose())
    jest.useRealTimers()
    jest.restoreAllMocks()
    return { whiteMs, slotMs }
  }

  it("keeps the strobe rig's flash whole beside a rig with no strobe lights", async () => {
    const alone = await strobeThenOff(false)
    const shared = await strobeThenOff(true)

    expect(alone.whiteMs).toBeGreaterThan(0)
    expect(shared.whiteMs).toBe(alone.whiteMs)
  })

  it('keeps the strobe slot as long as alone beside a rig with no strobe lights', async () => {
    const alone = await strobeThenOff(false)
    const shared = await strobeThenOff(true)

    expect(alone.slotMs).toBeGreaterThan(0)
    expect(shared.slotMs).toBe(alone.slotMs)
  })
})
