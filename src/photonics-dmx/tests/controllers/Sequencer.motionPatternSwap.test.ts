import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'
import { getEffectSingleColor } from '../../effects/effectSingleColor'
import type { ResolvedMotionPatternSetting } from '../../cues/node/compiler/ActionEffectFactory'
import type { RGBIO } from '../../types'

const RED: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }

const sweep: ResolvedMotionPatternSetting = {
  pattern: 'linear-sweep',
  speedHz: 1,
  sizeDeg: 20,
  fanSpreadDeg: 0,
  panWaveform: 'sine',
  tiltWaveform: 'sine',
  panAmplitudeDeg: 0,
  tiltAmplitudeDeg: 20,
  panPhaseOffsetDeg: 0,
  panFreqMultiplier: 1,
  tiltFreqMultiplier: 1,
  linearSweepAxis: 'vertical',
  gimbalCompensation: false,
  bearingDeg: 180,
  reverse: false,
}

describe('motion pattern swaps between ticks', () => {
  let harness: SequencerHarness
  let lightId: string
  let tilts: Array<number | undefined>

  beforeEach(() => {
    harness = createSequencerHarness({ frontCount: 1, backCount: 0, movingHead: true })
    lightId = harness.frontLightIds[0]
    harness.sequencer.setEffect(
      'look',
      getEffectSingleColor({ color: RED, duration: 0, lights: lights() }),
    )
    harness.sequencer.addMotionPattern('old', sweep, lights(), 120, 0)
    harness.advanceBy(100)
    tilts = []
    harness.lightStateManager.onLightStatesUpdated((states) => {
      tilts.push(states.get(lightId)?.tilt)
    })
  })

  afterEach(() => harness.cleanup())

  const lights = (): ReturnType<SequencerHarness['lightManager']['getLights']> =>
    harness.lightManager.getLights(['front'], 'all')

  it('a pattern stopped and another started on its layer publishes every frame with an aim', () => {
    harness.sequencer.removeMotionPattern('old')
    harness.sequencer.addMotionPattern('new', { ...sweep, tiltAmplitudeDeg: 10 }, lights(), 120, 0)
    harness.advanceBy(30)

    expect(tilts.length).toBeGreaterThan(0)
    expect(tilts).not.toContain(undefined)
  })

  it('a pattern re-added under its name with a new speed publishes every frame with an aim', () => {
    harness.sequencer.addMotionPattern('old', { ...sweep, speedHz: 2 }, lights(), 120, 0)
    harness.advanceBy(30)

    expect(tilts.length).toBeGreaterThan(0)
    expect(tilts).not.toContain(undefined)
    expect(harness.sequencer.getMotionPattern('old')?.config.speedHz).toBe(2)
  })

  it('a pattern re-added under its name on another layer lets go of its old layer', () => {
    harness.sequencer.addMotionPattern('old', sweep, lights(), 130, 0)
    harness.advanceBy(30)
    const swapTilts = [...tilts]
    harness.sequencer.removeMotionPattern('old')
    harness.advanceBy(10)

    expect(swapTilts).not.toContain(undefined)
    expect(harness.getLightState(lightId)?.tilt).toBeUndefined()
  })

  it('a set replacing the look between the swap and the next tick keeps the aim', () => {
    harness.sequencer.removeMotionPattern('old')
    harness.sequencer.setEffect(
      'next look',
      getEffectSingleColor({ color: RED, duration: 0, lights: lights() }),
    )
    harness.sequencer.addMotionPattern('new', { ...sweep, tiltAmplitudeDeg: 10 }, lights(), 120, 0)
    harness.advanceBy(30)

    expect(tilts.length).toBeGreaterThan(0)
    expect(tilts).not.toContain(undefined)
  })

  it('a mute between a pattern stopping and the next tick keeps the aim', () => {
    harness.sequencer.removeMotionPattern('old')
    harness.sequencer.holdOcclusion(true)

    expect(tilts).toHaveLength(1)
    expect(tilts[0]).toBeDefined()
  })

  it('a pattern stopped with nothing taking over homes the head on the next tick', () => {
    harness.sequencer.removeMotionPattern('old')
    expect(tilts).toHaveLength(0)

    harness.advanceBy(10)

    expect(tilts).toStrictEqual([undefined])
    expect(harness.getLightState(lightId)?.red).toBe(255)
  })
})

describe('a motion pattern re-added on fewer lights', () => {
  let harness: SequencerHarness

  beforeEach(() => {
    harness = createSequencerHarness({ frontCount: 2, backCount: 0, movingHead: true })
  })

  afterEach(() => harness.cleanup())

  it('keeps aiming the lights it drives and lets go of the other on the next tick', () => {
    const [kept, dropped] = harness.lightManager.getLights(['front'], 'all')
    harness.sequencer.addMotionPattern('sweep', sweep, [kept, dropped], 120, 0)
    harness.advanceBy(100)

    harness.sequencer.addMotionPattern('sweep', { ...sweep, speedHz: 2 }, [kept], 120, 0)
    expect(harness.getLightState(dropped.id)?.tilt).toBeDefined()
    harness.advanceBy(10)

    expect(harness.getLightState(kept.id)?.tilt).toBeDefined()
    expect(harness.getLightState(dropped.id)?.tilt).toBeUndefined()
  })
})
