import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { performance } from 'perf_hooks'
import { Sequencer } from '../../controllers/sequencer/Sequencer'
import { LightTransitionController } from '../../controllers/sequencer/LightTransitionController'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { getEffectSingleColor } from '../../effects/effectSingleColor'
import { EasingType } from '../../easing'
import type { RGBIO, TrackedLight, WaitCondition } from '../../types'
import {
  ManualTestClock,
  createSequencerHarness,
  type SequencerHarness,
} from '../helpers/sequencerHarness'
import { createMockTrackedLight } from '../helpers/testFixtures'
import { OutputPacing } from '../../controllers/outputPacing'

const colour = (red: number, green: number, blue: number): RGBIO => ({
  red,
  green,
  blue,
  intensity: 255,
  opacity: 1,
  blendMode: 'replace',
})

const RED = colour(255, 0, 0)
const BLUE = colour(0, 0, 255)
const GREEN = colour(0, 255, 0)

const rgbOf = (state: RGBIO | null) => ({
  red: state?.red ?? 0,
  green: state?.green ?? 0,
  blue: state?.blue ?? 0,
})

describe('Sequencer', () => {
  let harness: SequencerHarness
  let front: TrackedLight[]

  beforeEach(() => {
    harness = createSequencerHarness({ frontCount: 2, backCount: 0 })
    front = harness.lightManager.getLights(['front'], 'all')
  })

  afterEach(() => harness.cleanup())

  const look = (
    lights: TrackedLight[],
    color: RGBIO,
    layer: number,
    duration = 0,
    waitFor: WaitCondition = 'none',
  ) => getEffectSingleColor({ color, duration, lights, layer, waitFor, easing: EasingType.LINEAR })

  describe('addEffect', () => {
    it('fades a light to the effect colour over its duration', () => {
      harness.sequencer.addEffect('fade-red', look([front[0]], RED, 0, 100))

      harness.advanceBy(50)
      const halfway = harness.getLightState(front[0].id)?.red ?? 0
      expect(halfway).toBeGreaterThan(0)
      expect(halfway).toBeLessThan(255)

      harness.advanceBy(60)
      expect(rgbOf(harness.getLightState(front[0].id))).toEqual({ red: 255, green: 0, blue: 0 })
    })

    it('leaves the effects on other lights and layers running', () => {
      harness.sequencer.addEffect('red', look([front[0]], RED, 0), true)
      harness.sequencer.addEffect('blue', look([front[1]], BLUE, 1), true)
      harness.advanceBy(20)

      expect(rgbOf(harness.getLightState(front[0].id))).toEqual({ red: 255, green: 0, blue: 0 })
      expect(rgbOf(harness.getLightState(front[1].id))).toEqual({ red: 0, green: 0, blue: 255 })
    })
  })

  describe('setEffect', () => {
    it('clears every running effect before starting its own', () => {
      harness.sequencer.addEffect('red', look([front[0]], RED, 0), true)
      harness.sequencer.addEffect('blue', look([front[1]], BLUE, 1), true)
      harness.advanceBy(20)

      harness.sequencer.setEffect('green', look([front[0]], GREEN, 0), true)
      harness.advanceBy(20)

      expect(rgbOf(harness.getLightState(front[0].id))).toEqual({ red: 0, green: 255, blue: 0 })
      expect(harness.sequencer.getActiveEffectsForLight(front[1].id).size).toBe(0)
    })
  })

  describe('setState', () => {
    it('brings the lights to the colour once the time has run', () => {
      harness.sequencer.setState(front, BLUE, 100)
      harness.advanceBy(120)

      for (const light of front) {
        expect(rgbOf(harness.getLightState(light.id))).toEqual({ red: 0, green: 0, blue: 255 })
      }
    })
  })

  describe('song events', () => {
    it.each<[WaitCondition, (sequencer: Sequencer) => void]>([
      ['keyframe', (sequencer) => sequencer.onKeyframe()],
      ['keyframe-next', (sequencer) => sequencer.onKeyframeNext()],
      ['keyframe-previous', (sequencer) => sequencer.onKeyframePrevious()],
      ['keyframe-first', (sequencer) => sequencer.onKeyframeFirst()],
    ])('holds a %s-gated transition until that event arrives', (condition, fire) => {
      harness.sequencer.addEffect('gated', look([front[0]], RED, 0, 0, condition))
      harness.advanceBy(20)
      expect(harness.getLightState(front[0].id)?.red ?? 0).toBe(0)

      fire(harness.sequencer)
      harness.advanceBy(20)
      expect(rgbOf(harness.getLightState(front[0].id))).toEqual({ red: 255, green: 0, blue: 0 })
    })
  })

  describe('cancelBlackout', () => {
    it('lets a look submitted after the cancel light the rig', () => {
      void harness.sequencer.blackout(1000)
      harness.advanceBy(20)
      harness.sequencer.cancelBlackout()
      expect(harness.sequencer.isBlackoutActive()).toBe(false)

      harness.sequencer.addEffect('red', look(front, RED, 0), true)
      harness.advanceBy(20)
      for (const light of front) {
        expect(rgbOf(harness.getLightState(light.id))).toEqual({ red: 255, green: 0, blue: 0 })
      }
    })
  })

  describe('shutdown', () => {
    it('removes its effects and leaves the clock it shares, which keeps driving the other sequencer', () => {
      const clock = new ManualTestClock()
      const nowSpy = jest
        .spyOn(performance, 'now')
        .mockImplementation(() => clock.getCurrentTimeMs())
      const stoppedState = new LightStateManager()
      const runningState = new LightStateManager()
      const stopped = new Sequencer(
        new LightTransitionController(stoppedState),
        clock,
        '',
        new OutputPacing(),
      )
      const running = new Sequencer(
        new LightTransitionController(runningState),
        clock,
        '',
        new OutputPacing(),
      )
      const light = createMockTrackedLight({ id: 'shared-clock-light' })
      try {
        stopped.addEffect('fade', look([light], RED, 0, 200))
        running.addEffect('fade', look([light], RED, 0, 200))
        clock.tick(100)
        expect(stoppedState.getLightState(light.id)?.red ?? 0).toBeGreaterThan(0)

        stopped.shutdown()
        stopped.addEffect('after-shutdown', look([light], BLUE, 0))
        clock.tick(150)

        expect(rgbOf(stoppedState.getLightState(light.id))).toEqual({ red: 0, green: 0, blue: 0 })
        expect(runningState.getLightState(light.id)?.red).toBe(255)
      } finally {
        running.shutdown()
        nowSpy.mockRestore()
      }
    })
  })
})
