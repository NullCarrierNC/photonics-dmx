import { describe, expect, it } from '@jest/globals'
import { MotionPatternEngine } from '../../controllers/sequencer/MotionPatternEngine'
import { LightTransitionController } from '../../controllers/sequencer/LightTransitionController'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import type { ResolvedMotionPatternSetting } from '../../cues/node/compiler/ActionEffectFactory'
import { DEFAULT_MOVING_HEAD_FIXTURE_CONFIG, type FixtureConfig } from '../../types'

const config = DEFAULT_MOVING_HEAD_FIXTURE_CONFIG as FixtureConfig
const LIGHT_COUNT = 4
const FRAMES_PER_PERIOD = 16
const QUARTER_FRAME = FRAMES_PER_PERIOD / 4

const pendulumResolved: ResolvedMotionPatternSetting = {
  pattern: 'pendulum',
  speedHz: 1,
  sizeDeg: 25,
  fanSpreadDeg: 0,
  panWaveform: 'sine',
  tiltWaveform: 'cosine',
  panAmplitudeDeg: 25,
  tiltAmplitudeDeg: 25,
  panPhaseOffsetDeg: 0,
  panFreqMultiplier: 1,
  tiltFreqMultiplier: 2,
  linearSweepAxis: 'horizontal',
  gimbalCompensation: false,
  bearingDeg: 180,
  reverse: false,
}

const horizontalSweepResolved: ResolvedMotionPatternSetting = {
  pattern: 'linear-sweep',
  speedHz: 2,
  sizeDeg: 20,
  fanSpreadDeg: 0,
  panWaveform: 'sine',
  tiltWaveform: 'sine',
  panAmplitudeDeg: 20,
  tiltAmplitudeDeg: 0,
  panPhaseOffsetDeg: 0,
  panFreqMultiplier: 1,
  tiltFreqMultiplier: 1,
  linearSweepAxis: 'horizontal',
  gimbalCompensation: false,
  bearingDeg: 180,
  reverse: false,
}

type Aim = { pan: number; tilt: number }

/** Pan and tilt percent per light (outer index) per frame (inner index) across one period. */
function fanFrames(setting: ResolvedMotionPatternSetting, fanSpreadDeg: number): Aim[][] {
  const ltc = new LightTransitionController(new LightStateManager())
  const engine = new MotionPatternEngine(ltc)
  const lights = Array.from({ length: LIGHT_COUNT }, (_, i) => ({
    id: `mh-${i + 1}`,
    position: i + 1,
    config,
  }))
  engine.addPattern({
    name: 'fan',
    config: { ...setting, fanSpreadDeg },
    lights,
    layer: 120,
    startTime: 0,
    rampUpDurationMs: 0,
  })
  const frameMs = 1000 / setting.speedHz / FRAMES_PER_PERIOD
  const perLight: Aim[][] = lights.map(() => [])
  for (let f = 0; f < FRAMES_PER_PERIOD; f++) {
    engine.advanceFrame({ frameStartTime: f * frameMs, deltaTime: frameMs, frameIndex: f })
    lights.forEach((light, i) => {
      const state = ltc.getLightState(light.id, 120)
      perLight[i]!.push({ pan: state.pan!, tilt: state.tilt! })
    })
  }
  return perLight
}

describe.each([
  ['pendulum', pendulumResolved],
  ['horizontal linear sweep', horizontalSweepResolved],
])('fan spread on a %s', (label, setting) => {
  it('a zero spread aims every light at the same pan and tilt on every frame', () => {
    const perLight = fanFrames(setting, 0)

    for (let f = 0; f < FRAMES_PER_PERIOD; f++) {
      for (let i = 1; i < LIGHT_COUNT; i++) {
        expect(perLight[i]![f]!.pan).toBeCloseTo(perLight[0]![f]!.pan, 6)
        expect(perLight[i]![f]!.tilt).toBeCloseTo(perLight[0]![f]!.tilt, 6)
      }
    }
  })

  it('a full-turn spread places each light a quarter cycle apart on the same path', () => {
    const perLight = fanFrames(setting, 360)
    const atQuarter = perLight.map((frames) => frames[QUARTER_FRAME]!)
    const pans = atQuarter.map((aim) => aim.pan)

    expect(pans[0]).toBeCloseTo(Math.max(...perLight[0]!.map((aim) => aim.pan)), 6)
    expect(pans[0]! - config.panHome).toBeGreaterThan(1)
    expect(pans[0]! - config.panHome).toBeCloseTo(config.panHome - pans[2]!, 6)
    expect(pans[1]).toBeCloseTo(config.panHome, 6)
    expect(pans[3]).toBeCloseTo(config.panHome, 6)

    if (label === 'pendulum') {
      expect(atQuarter[2]!.tilt).toBeCloseTo(atQuarter[0]!.tilt, 6)
      expect(atQuarter[1]!.tilt - config.tiltHome).toBeCloseTo(
        config.tiltHome - atQuarter[0]!.tilt,
        6,
      )
    }
  })

  it('a full-turn spread runs each light through the lead light path shifted in time', () => {
    const perLight = fanFrames(setting, 360)
    const shiftPerLight = FRAMES_PER_PERIOD / LIGHT_COUNT

    for (let k = 1; k < LIGHT_COUNT; k++) {
      for (let f = 0; f < FRAMES_PER_PERIOD; f++) {
        const lead = perLight[0]![(f + k * shiftPerLight) % FRAMES_PER_PERIOD]!
        expect(perLight[k]![f]!.pan).toBeCloseTo(lead.pan, 6)
        expect(perLight[k]![f]!.tilt).toBeCloseTo(lead.tilt, 6)
      }
    }
  })
})
