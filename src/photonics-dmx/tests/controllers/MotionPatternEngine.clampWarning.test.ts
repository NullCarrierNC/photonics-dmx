import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'
import type { ResolvedMotionPatternSetting } from '../../cues/node/compiler/ActionEffectFactory'
import { resetLogConfiguration, setLogSink } from '../../../shared/logger'

const sweep: ResolvedMotionPatternSetting = {
  pattern: 'linear-sweep',
  speedHz: 0.5,
  sizeDeg: 400,
  fanSpreadDeg: 0,
  panWaveform: 'sine',
  tiltWaveform: 'square',
  panAmplitudeDeg: 0,
  tiltAmplitudeDeg: 400,
  panPhaseOffsetDeg: 0,
  panFreqMultiplier: 1,
  tiltFreqMultiplier: 1,
  linearSweepAxis: 'vertical',
  gimbalCompensation: false,
  bearingDeg: 180,
  reverse: false,
}

describe('motion pattern clamp warnings', () => {
  let harness: SequencerHarness
  let warnings: string[]

  beforeEach(() => {
    harness = createSequencerHarness({ frontCount: 2, backCount: 0, movingHead: true })
    warnings = []
    setLogSink((entry) => {
      if (entry.message.includes('clamped from')) warnings.push(entry.message)
    })
  })

  afterEach(() => {
    harness.cleanup()
    resetLogConfiguration()
  })

  const lights = (): ReturnType<SequencerHarness['lightManager']['getLights']> =>
    harness.lightManager.getLights(['front'], 'all')
  const run = (ms: number): void => {
    for (let elapsed = 0; elapsed < ms; elapsed += 10) harness.advanceBy(10)
  }

  it('warns once per light and axis while a pattern stays past the range', () => {
    harness.sequencer.addMotionPattern('big', sweep, lights(), 120, 0)
    run(1000)

    expect(warnings).toHaveLength(2)
    expect(warnings.some((message) => message.includes('front-1 tilt'))).toBe(true)
    expect(warnings.some((message) => message.includes('front-2 tilt'))).toBe(true)
  })

  it('names the pattern in each line', () => {
    harness.sequencer.addMotionPattern('big', sweep, lights(), 120, 0)
    run(100)

    expect(warnings).toHaveLength(2)
    expect(warnings.every((message) => message.includes("'big'"))).toBe(true)
  })

  it('warns again when an axis leaves the range after coming back into it', () => {
    const [head] = lights()
    harness.sequencer.addMotionPattern(
      'swing',
      { ...sweep, speedHz: 1, sizeDeg: 300, tiltWaveform: 'sine', tiltAmplitudeDeg: 300 },
      [head],
      120,
      0,
    )
    run(2000)

    expect(warnings).toHaveLength(4)
  })

  it('warns for a new run of the pattern', () => {
    harness.sequencer.addMotionPattern('big', sweep, lights(), 120, 0)
    run(100)
    harness.sequencer.removeMotionPattern('big')
    run(20)
    harness.sequencer.addMotionPattern('big', sweep, lights(), 120, 0)
    run(100)

    expect(warnings).toHaveLength(4)
  })
})
