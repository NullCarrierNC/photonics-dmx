import { performance } from 'perf_hooks'
import { Sequencer } from '../../controllers/sequencer/Sequencer'
import { LightTransitionController } from '../../controllers/sequencer/LightTransitionController'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { rgbLight, rgbMovingHeadLight, createMockLightingConfig } from './testFixtures'
import type { ClockSource } from '../../controllers/sequencer/Clock'
import { ConfigStrobeType } from '../../types'
import type { DmxLight, RGBIO } from '../../types'
import { OutputPacing } from '../../controllers/outputPacing'

/** A clock the test advances by hand, one tick per `tick` call. */
export class ManualTestClock implements ClockSource {
  private callbacks = new Set<(deltaTime: number) => void>()
  private currentTimeMs = 0
  private tickCount = 0

  constructor(private readonly intervalMs: number = 10) {}

  public getIntervalMs(): number {
    return this.intervalMs
  }

  public onTick(callback: (deltaTime: number) => void): void {
    this.callbacks.add(callback)
  }

  public offTick(callback: (deltaTime: number) => void): void {
    this.callbacks.delete(callback)
  }

  public start(): void {
    // no-op
  }

  public stop(): void {
    // no-op
  }

  public isActive(): boolean {
    return true
  }

  public getCurrentTimeMs(): number {
    return this.currentTimeMs
  }

  public getAbsoluteTimeMs(): number {
    return this.currentTimeMs
  }

  public getTickCount(): number {
    return this.tickCount
  }

  public destroy(): void {
    this.callbacks.clear()
  }

  public tick(deltaMs: number): void {
    this.currentTimeMs += deltaMs
    this.tickCount += 1
    for (const cb of Array.from(this.callbacks)) {
      cb(deltaMs)
    }
  }
}

export type SequencerHarness = {
  sequencer: Sequencer
  lightManager: DmxLightManager
  lightStateManager: LightStateManager
  frontLightIds: string[]
  backLightIds: string[]
  allLightIds: string[]
  advanceBy: (ms: number) => void
  getLightState: (lightId: string) => RGBIO | null
  cleanup: () => void
}

type SequencerHarnessOptions = {
  frontCount?: number
  backCount?: number
  strobeCount?: number
  /** When true, front/back lights are RGB moving heads (pan/tilt) so motion output is meaningful. */
  movingHead?: boolean
}

const createLights = (
  count: number,
  group: 'front' | 'back' | 'strobe',
  startIndex: number,
  movingHead: boolean,
): DmxLight[] => {
  const factory = movingHead && group !== 'strobe' ? rgbMovingHeadLight : rgbLight
  return Array.from({ length: count }, (_, index) =>
    factory({
      id: `${group}-${startIndex + index + 1}`,
      group,
      position: startIndex + index + 1,
      isStrobeEnabled: group === 'strobe',
    }),
  )
}

export const createSequencerHarness = (options: SequencerHarnessOptions = {}): SequencerHarness => {
  const { frontCount = 4, backCount = 4, strobeCount = 0, movingHead = false } = options

  const frontLights = createLights(frontCount, 'front', 0, movingHead)
  const backLights = createLights(backCount, 'back', frontCount, movingHead)
  const strobeLights = createLights(strobeCount, 'strobe', frontCount + backCount, movingHead)

  // The strobe row is marked "Use as strobe", which strobes in a Strobe Enabled Lights rig.
  const config = createMockLightingConfig({
    numLights: frontCount + backCount + strobeCount,
    strobeType: strobeCount > 0 ? ConfigStrobeType.AllCapable : ConfigStrobeType.None,
    frontLights,
    backLights,
    strobeLights,
  })

  const lightManager = new DmxLightManager(config)
  const clock = new ManualTestClock()
  const lightStateManager = new LightStateManager()
  const lightTransitionController = new LightTransitionController(lightStateManager)
  const performanceSpy = jest
    .spyOn(performance, 'now')
    .mockImplementation(() => clock.getCurrentTimeMs())
  const sequencer = new Sequencer(lightTransitionController, clock, '', new OutputPacing())

  const frontLightIds = lightManager.getLights(['front'], ['all']).map((light) => light.id)
  const backLightIds = lightManager.getLights(['back'], ['all']).map((light) => light.id)
  const allLightIds = lightManager.getLights(['front', 'back'], ['all']).map((light) => light.id)

  return {
    sequencer,
    lightManager,
    lightStateManager,
    frontLightIds,
    backLightIds,
    allLightIds,
    advanceBy: (ms: number) => clock.tick(ms),
    getLightState: (lightId: string) => lightStateManager.getLightState(lightId),
    cleanup: () => {
      sequencer.shutdown()
      performanceSpy.mockRestore()
    },
  }
}
