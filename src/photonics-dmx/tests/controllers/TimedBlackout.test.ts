/**
 * The timed blackout against a real sequencer.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'
import { getEffectSingleColor } from '../../effects/effectSingleColor'
import type { Effect, RGBIO } from '../../types'
import type { Sequencer } from '../../controllers/sequencer/Sequencer'
import type { ResolvedMotionPatternSetting } from '../../cues/node/compiler/ActionEffectFactory'

const WHITE: RGBIO = {
  red: 255,
  green: 255,
  blue: 255,
  intensity: 255,
  opacity: 1,
  blendMode: 'replace',
}

describe('timed blackout', () => {
  let harness: SequencerHarness

  beforeEach(() => {
    harness = createSequencerHarness({ frontCount: 2, backCount: 2 })
  })

  afterEach(() => harness.cleanup())

  /**
   * Submits a lit look and settles it, so the transitions behind it have completed and been reaped.
   */
  const lightEverything = (name: string): void => {
    harness.sequencer.setEffect(
      name,
      getEffectSingleColor({
        color: WHITE,
        duration: 0,
        lights: harness.lightManager.getLights(['front', 'back'], 'all'),
        layer: 0,
      }),
      true,
    )
    harness.advanceBy(50)
  }

  const anyLit = (): boolean =>
    harness.allLightIds.some((id) => (harness.getLightState(id)?.intensity ?? 0) > 0)

  /** The run id the lit look is looping under, and whether the registry still holds it. */
  const runState = (): { runId: string; isLive: () => boolean } => {
    const runId = harness.sequencer
      .getActiveEffectsForLight(harness.allLightIds[0])
      .get(0)?.effectRunId
    expect(runId).toBeDefined()
    const persistentRuns = (
      harness.sequencer as unknown as {
        effectManager: { persistentRuns: { has(id: string): boolean } }
      }
    ).effectManager.persistentRuns
    return { runId: runId!, isLive: () => persistentRuns.has(runId!) }
  }

  it('retires the run of a persistent look it wipes instantly', async () => {
    lightEverything('settled-look')
    const { isLive } = runState()
    expect(isLive()).toBe(true)

    await harness.sequencer.blackout(0)
    harness.advanceBy(10)

    expect(isLive()).toBe(false)
  })

  it('retires the run of a persistent look when the fade completes', async () => {
    lightEverything('settled-look')
    const { isLive } = runState()

    const done = harness.sequencer.blackout(50)
    // Long enough for the fade's own completion timer to have fired.
    harness.advanceBy(80)
    await done

    expect(isLive()).toBe(false)
  })

  it('darkens a look whose transitions have all finished', () => {
    lightEverything('settled-look')
    expect(anyLit()).toBe(true)

    void harness.sequencer.blackout(100)
    harness.advanceBy(100)

    expect(anyLit()).toBe(false)
  })

  it('darkens every light in the rig, not only the ones still fading', () => {
    lightEverything('settled-look')

    void harness.sequencer.blackout(100)
    harness.advanceBy(100)

    for (const id of harness.allLightIds) {
      expect(harness.getLightState(id)?.intensity ?? 0).toBe(0)
    }
  })

  it('darkens a look that is still fading', () => {
    harness.sequencer.setEffect(
      'fading-look',
      getEffectSingleColor({
        color: WHITE,
        duration: 400,
        lights: harness.lightManager.getLights(['front', 'back'], 'all'),
        layer: 0,
      }),
      true,
    )
    harness.advanceBy(200)
    expect(anyLit()).toBe(true)

    void harness.sequencer.blackout(100)
    harness.advanceBy(100)

    expect(anyLit()).toBe(false)
  })

  it('resolves once the fade has run', async () => {
    lightEverything('settled-look')

    const done = harness.sequencer.blackout(20)
    harness.advanceBy(50)

    await expect(done).resolves.toBeUndefined()
  })

  it('goes dark at once when an instant blackout lands during a fade', async () => {
    lightEverything('settled-look')

    void harness.sequencer.blackout(500)
    harness.advanceBy(100)
    expect(anyLit()).toBe(true)

    await harness.sequencer.blackout(0)
    harness.advanceBy(10)

    expect(anyLit()).toBe(false)
  })

  it('drops the queue of a layer whose effects all ended in the frame an instant blackout lands', () => {
    const [queuedOn, waitedOn] = harness.lightManager.getLights(['front'], 'all')
    const onLayer3 = (light: typeof queuedOn, duration: number) =>
      getEffectSingleColor({ color: WHITE, duration, lights: [light], layer: 3 })
    harness.sequencer.addEffectUnblockedNameWithCallback('waited', onLayer3(waitedOn, 50), () => {
      void harness.sequencer.blackout(0)
    })
    harness.sequencer.addEffect('queued', onLayer3(queuedOn, 50))
    harness.sequencer.addEffect('queued', onLayer3(queuedOn, 2000))

    for (let elapsed = 0; elapsed < 600; elapsed += 10) {
      harness.advanceBy(10)
    }

    expect(harness.sequencer.getActiveEffectsForLight(queuedOn.id).get(3)).toBeUndefined()
    expect(anyLit()).toBe(false)
  })

  it('leaves a look that starts after an instant blackout alone', async () => {
    lightEverything('settled-look')

    void harness.sequencer.blackout(500)
    harness.advanceBy(100)
    await harness.sequencer.blackout(0)
    harness.advanceBy(10)

    lightEverything('look-after')
    harness.advanceBy(500)

    expect(anyLit()).toBe(true)
  })

  it('does not leave the completed fade behind to hide a later add-only submission', async () => {
    lightEverything('settled-look')

    const done = harness.sequencer.blackout(50)
    // Long enough for the fade's own +16ms completion timer to have fired.
    harness.advanceBy(80)
    await done
    expect(anyLit()).toBe(false)

    // A non-clearing submission (unlike setEffect, this never touches layer 255 itself), the way
    // a secondary or effect-raiser cue resubmits its look every frame.
    harness.sequencer.addEffect(
      'after-blackout',
      getEffectSingleColor({
        color: WHITE,
        duration: 0,
        lights: harness.lightManager.getLights(['front', 'back'], 'all'),
        layer: 101,
      }),
      true,
    )
    harness.advanceBy(50)

    expect(anyLit()).toBe(true)
  })

  it("fades from the light's actual blended colour, not layer 0, when nothing is on layer 0", () => {
    // The look lives on a layer above 0, so layer 0 itself holds no state at all.
    harness.sequencer.setEffect(
      'raised-look',
      getEffectSingleColor({
        color: WHITE,
        duration: 0,
        lights: harness.lightManager.getLights(['front', 'back'], 'all'),
        layer: 5,
      }),
      true,
    )
    harness.advanceBy(50)
    expect(anyLit()).toBe(true)

    void harness.sequencer.blackout(100)
    harness.advanceBy(1)

    // Barely into a 100ms fade: still close to the original colour rather than already black,
    // which is what reading layer 0's (empty) state as the fade's start colour would produce.
    const sampleId = harness.allLightIds[0]
    expect(harness.getLightState(sampleId)?.intensity ?? 0).toBeGreaterThan(200)
  })

  /** A persistent look above layer 0, the way a primary cue leaves its effects up when it stops. */
  const lightRaisedLook = (): void => {
    harness.sequencer.setEffect(
      'raised-look',
      getEffectSingleColor({
        color: WHITE,
        duration: 0,
        lights: harness.lightManager.getLights(['front', 'back'], 'all'),
        layer: 5,
      }),
      true,
    )
    harness.advanceBy(50)
  }

  it('keeps a look above layer 0 dark once the fade has completed', async () => {
    lightRaisedLook()
    expect(anyLit()).toBe(true)

    const done = harness.sequencer.blackout(50)
    harness.advanceBy(80)
    await done
    harness.advanceBy(100)

    expect(anyLit()).toBe(false)
  })

  it('stays dark through a held slow blackout that restarts its fade', async () => {
    lightRaisedLook()

    // A chart-held Blackout_Slow asks again on every frame; each request after a completed fade
    // starts a new one.
    for (let i = 0; i < 6; i++) {
      const done = harness.sequencer.blackout(50)
      harness.advanceBy(80)
      await done
      harness.advanceBy(20)
      expect(anyLit()).toBe(false)
    }
  })

  type WaiterSubmit = (name: string, effect: Effect, onComplete: () => void) => boolean
  const waiterVariants: Array<[string, (sequencer: Sequencer) => WaiterSubmit]> = [
    ['addEffectUnblockedNameWithCallback', (s) => s.addEffectUnblockedNameWithCallback.bind(s)],
    ['setEffectUnblockedNameWithCallback', (s) => s.setEffectUnblockedNameWithCallback.bind(s)],
    ['updateEffectWithCallback', (s) => s.updateEffectWithCallback.bind(s)],
    ['replaceEffectWithCallback', (s) => s.replaceEffectWithCallback.bind(s)],
  ]

  it.each(waiterVariants)('refuses %s while the fade runs and lets it finish', (_, variant) => {
    lightEverything('look')
    void harness.sequencer.blackout(500)
    harness.advanceBy(10)

    const submit = variant(harness.sequencer)
    const accepted = submit(
      'waiter',
      getEffectSingleColor({
        color: WHITE,
        duration: 0,
        lights: harness.lightManager.getLights(['front'], 'all'),
        layer: 3,
      }),
      () => {},
    )

    expect(accepted).toBe(false)
    expect(harness.sequencer.isBlackoutActive()).toBe(true)
  })

  type Submit = (name: string, effect: Effect) => unknown
  const variants: Array<[string, (sequencer: Sequencer) => Submit]> = [
    ['addEffect', (s) => s.addEffect.bind(s)],
    ['setEffect', (s) => s.setEffect.bind(s)],
    ['replaceEffect', (s) => s.replaceEffect.bind(s)],
    ['updateEffect', (s) => s.updateEffect.bind(s)],
    ['addEffectUnblockedName', (s) => s.addEffectUnblockedName.bind(s)],
    ['setEffectUnblockedName', (s) => s.setEffectUnblockedName.bind(s)],
  ]

  it.each(variants)('refuses %s while the fade runs and lands dark', (_, variant) => {
    lightEverything('look')
    void harness.sequencer.blackout(100)
    harness.advanceBy(10)

    variant(harness.sequencer)(
      'during-fade',
      getEffectSingleColor({
        color: WHITE,
        duration: 0,
        lights: harness.lightManager.getLights(['front', 'back'], 'all'),
        layer: 3,
      }),
    )
    expect(harness.sequencer.isBlackoutActive()).toBe(true)
    harness.advanceBy(100)

    expect(anyLit()).toBe(false)
  })

  it('reports false from replaceEffect while the fade runs', () => {
    lightEverything('look')
    void harness.sequencer.blackout(100)
    harness.advanceBy(10)

    const applied = harness.sequencer.replaceEffect(
      'during-fade',
      getEffectSingleColor({
        color: WHITE,
        duration: 0,
        lights: harness.lightManager.getLights(['front'], 'all'),
        layer: 3,
      }),
    )

    expect(applied).toBe(false)
  })

  it('reports the submissions a blackout refuses once for each blackout', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const refusals = (): number =>
      warn.mock.calls.filter(([line]) => String(line).includes('blackout is in progress')).length
    const submitDuringFade = (count: number): void => {
      for (let i = 0; i < count; i++) {
        harness.sequencer.addEffect(
          `during-fade-${i % 2}`,
          getEffectSingleColor({
            color: WHITE,
            duration: 0,
            lights: harness.lightManager.getLights(['front'], 'all'),
            layer: 3,
          }),
        )
      }
    }
    try {
      lightEverything('look')
      const first = harness.sequencer.blackout(20)
      submitDuringFade(20)
      expect(refusals()).toBe(1)
      harness.advanceBy(30)
      await first

      lightEverything('look-again')
      void harness.sequencer.blackout(100)
      submitDuringFade(20)
      expect(refusals()).toBe(2)
    } finally {
      warn.mockRestore()
    }
  })

  it('ends the fade for setState and shows the state it sets', () => {
    lightEverything('look')
    void harness.sequencer.blackout(100)
    harness.advanceBy(10)

    harness.sequencer.setState(harness.lightManager.getLights(['front'], 'all'), WHITE, 0)
    harness.advanceBy(100)

    expect(harness.sequencer.isBlackoutActive()).toBe(false)
    expect(harness.getLightState(harness.frontLightIds[0])?.intensity).toBe(255)
  })
})

describe('timed blackout on moving heads', () => {
  const MOTION_LAYER = 120
  const nod: ResolvedMotionPatternSetting = {
    pattern: 'linear-sweep',
    speedHz: 1,
    sizeDeg: 40,
    fanSpreadDeg: 0,
    panWaveform: 'sine',
    tiltWaveform: 'sine',
    panAmplitudeDeg: 0,
    tiltAmplitudeDeg: 40,
    panPhaseOffsetDeg: 0,
    panFreqMultiplier: 1,
    tiltFreqMultiplier: 1,
    linearSweepAxis: 'vertical',
    gimbalCompensation: false,
    bearingDeg: 180,
    reverse: false,
  }
  let harness: SequencerHarness

  beforeEach(() => {
    harness = createSequencerHarness({ frontCount: 1, backCount: 0, movingHead: true })
  })

  afterEach(() => harness.cleanup())

  const lights = (): ReturnType<SequencerHarness['lightManager']['getLights']> =>
    harness.lightManager.getLights(['front'], 'all')
  const head = (): RGBIO | null => harness.getLightState(harness.frontLightIds[0])

  const lightAndNod = (): void => {
    harness.sequencer.setEffect(
      'look',
      getEffectSingleColor({ color: WHITE, duration: 0, lights: lights() }),
    )
    harness.sequencer.addMotionPattern('nod', nod, lights(), MOTION_LAYER, 0)
    harness.advanceBy(100)
  }

  const distinctTilts = (ms: number): Set<number | undefined> => {
    const tilts = new Set<number | undefined>()
    for (let elapsed = 0; elapsed < ms; elapsed += 50) {
      harness.advanceBy(50)
      tilts.add(head()?.tilt)
    }
    return tilts
  }

  const aimAt = (layer: number): void => {
    harness.sequencer.addEffect(
      'aim',
      getEffectSingleColor({
        color: { ...WHITE, intensity: 0, opacity: 0, pan: 70, tilt: 30 },
        duration: 0,
        lights: lights(),
        layer,
      }),
    )
  }

  it('keeps a motion pattern moving the heads through the fade', async () => {
    lightAndNod()

    const done = harness.sequencer.blackout(300)
    const tilts = new Set<number | undefined>()
    for (let elapsed = 0; elapsed < 300; elapsed += 50) {
      harness.advanceBy(50)
      tilts.add(head()?.tilt)
    }
    await done

    expect(tilts.size).toBeGreaterThan(3)
    expect(tilts.has(undefined)).toBe(false)
  })

  it('keeps a held aim through the fade', async () => {
    harness.sequencer.setEffect(
      'look',
      getEffectSingleColor({ color: WHITE, duration: 0, lights: lights() }),
    )
    harness.sequencer.addEffect(
      'aim',
      getEffectSingleColor({
        color: { ...WHITE, intensity: 0, opacity: 0, pan: 70, tilt: 30 },
        duration: 0,
        lights: lights(),
        layer: MOTION_LAYER,
      }),
    )
    harness.advanceBy(50)

    const done = harness.sequencer.blackout(100)
    harness.advanceBy(50)
    expect(head()).toMatchObject({ pan: 70, tilt: 30 })
    harness.advanceBy(60)
    await done
    harness.advanceBy(10)

    expect(head()).toMatchObject({ pan: 70, tilt: 30, intensity: 0 })
  })

  it('stops motion patterns and tells their listeners when the fade lands', async () => {
    lightAndNod()
    const cleared = jest.fn()
    harness.sequencer.onMotionPatternsCleared(cleared)

    const done = harness.sequencer.blackout(100)
    harness.advanceBy(110)
    expect(harness.sequencer.getMotionPattern('nod')).toBeDefined()
    await done
    harness.advanceBy(10)

    expect(harness.sequencer.getMotionPattern('nod')).toBeUndefined()
    expect(cleared).toHaveBeenCalledTimes(1)
    expect(head()?.intensity).toBe(0)
  })

  it('stops motion patterns on an instant blackout', async () => {
    lightAndNod()
    const cleared = jest.fn()
    harness.sequencer.onMotionPatternsCleared(cleared)

    await harness.sequencer.blackout(0)

    expect(harness.sequencer.getMotionPattern('nod')).toBeUndefined()
    expect(cleared).toHaveBeenCalledTimes(1)
  })

  it("holds a motion pattern's last aim through an instant blackout", async () => {
    lightAndNod()
    const { pan, tilt } = head()!

    await harness.sequencer.blackout(0)
    harness.advanceBy(10)
    harness.advanceBy(10)
    harness.advanceBy(200)

    expect(tilt).toBeDefined()
    expect(head()).toMatchObject({ pan, tilt, intensity: 0 })
  })

  it("holds a motion pattern's last aim when the fade lands", async () => {
    lightAndNod()

    const done = harness.sequencer.blackout(100)
    harness.advanceBy(110)
    await done
    const { pan, tilt } = head()!
    harness.advanceBy(10)
    harness.advanceBy(200)

    expect(tilt).toBeDefined()
    expect(head()).toMatchObject({ pan, tilt, intensity: 0 })
  })

  it('holds the aim of a pattern swapped in the frame an instant blackout lands', async () => {
    lightAndNod()
    const { pan, tilt } = head()!

    harness.sequencer.addMotionPattern('nod', { ...nod, speedHz: 2 }, lights(), MOTION_LAYER, 0)
    await harness.sequencer.blackout(0)
    harness.advanceBy(10)
    harness.advanceBy(10)

    expect(head()).toMatchObject({ pan, tilt })
  })

  it.each([
    ['below', 100],
    ['on', MOTION_LAYER],
    ['above', 130],
  ])('moves a held head with a later pattern %s its layer', async (_where, layer) => {
    lightAndNod()
    await harness.sequencer.blackout(0)
    harness.advanceBy(10)

    harness.sequencer.addMotionPattern('next', nod, lights(), layer, 0)

    expect(distinctTilts(300).size).toBeGreaterThan(3)
  })

  it.each([
    ['below', 100],
    ['on', MOTION_LAYER],
    ['above', 130],
  ])('aims a held head with a set-position %s its layer', async (_where, layer) => {
    lightAndNod()
    await harness.sequencer.blackout(0)
    harness.advanceBy(10)

    aimAt(layer)
    harness.advanceBy(10)
    harness.advanceBy(10)

    expect(head()).toMatchObject({ pan: 70, tilt: 30 })
  })

  it.each([100, 130])(
    'holds the aim of a pattern moved to layer %s in the frame an instant blackout lands',
    async (layer) => {
      lightAndNod()
      const { pan, tilt } = head()!

      harness.sequencer.addMotionPattern('nod', nod, lights(), layer, 0)
      await harness.sequencer.blackout(0)
      harness.advanceBy(10)
      harness.advanceBy(10)

      expect(tilt).toBeDefined()
      expect(head()).toMatchObject({ pan, tilt })
    },
  )

  it('sends a held head home when the pan and tilt clear', async () => {
    lightAndNod()
    await harness.sequencer.blackout(0)
    harness.advanceBy(10)

    harness.sequencer.schedulePanTiltClear()
    harness.advanceBy(10)
    harness.advanceBy(10)

    expect(head()?.tilt).toBeUndefined()
    expect(head()?.pan).toBeUndefined()
  })
})
