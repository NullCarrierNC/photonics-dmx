import { afterEach, describe, expect, it } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../../../helpers/sequencerHarness'
import { capEffectTriggers, nextMacrotask } from '../../../helpers/effectTriggerCap'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { EffectCompiler } from '../../../../cues/node/compiler/EffectCompiler'
import { EffectRegistry } from '../../../../cues/node/runtime/EffectRegistry'
import { LightingNodeCue } from '../../../../cues/node/runtime/LightingNodeCue'
import { CueType, defaultCueData, type CueData } from '../../../../cues/types/cueTypes'
import type {
  NetNodeCueDefinition,
  ValueSource,
  YargEffectDefinition,
} from '../../../../cues/types/nodeCueTypes'

const CAP = 1000

const lit = (value: string | number): ValueSource => ({ source: 'literal', value })

/** A blocking set-color on layer 5 of the front lights, held for `holdMs`. */
const heldColour = (id: string, color: string, holdMs: number): YargEffectDefinition => ({
  id,
  mode: 'yarg',
  name: id,
  nodes: {
    events: [],
    actions: [
      {
        id: `${id}-action`,
        type: 'action',
        effectType: 'set-color',
        target: { groups: lit('front'), filter: lit('all') },
        color: { name: lit(color), brightness: lit('high'), blendMode: lit('replace') },
        timing: {
          waitForCondition: lit('none'),
          waitForTime: lit(0),
          duration: lit(0),
          waitUntilCondition: lit('delay'),
          waitUntilTime: lit(holdMs),
        },
        layer: lit(5),
      },
    ],
    effectListeners: [{ id: `${id}-entry`, type: 'effect-listener' }],
  },
  connections: [{ from: `${id}-entry`, to: `${id}-action` }],
})

type Raise = { effectId: string; on?: 'cue-started' | 'cue-called' | 'beat'; persistent?: boolean }

/** A cue raising each effect from its event, the cue's start by default, persistent by default. */
const lookCue = (raises: Raise[]): NetNodeCueDefinition => {
  const on = (raise: Raise) => raise.on ?? 'cue-started'
  return {
    id: 'looks',
    name: 'Looks',
    kind: 'lighting',
    cueType: CueType.Verse,
    style: 'primary',
    nodes: {
      events: [...new Set(raises.map(on))].map((eventType) => ({
        id: eventType,
        type: 'event',
        eventType,
      })),
      actions: [],
      effectRaisers: raises.map((raise) => ({
        id: `raise-${raise.effectId}`,
        type: 'effect-raiser',
        effectId: raise.effectId,
        isPersistent: raise.persistent ?? true,
      })),
    },
    connections: raises.map((raise) => ({ from: on(raise), to: `raise-${raise.effectId}` })),
  }
}

const frame = (beat: CueData['beat'] = 'Off'): CueData => ({
  ...defaultCueData,
  currentScene: 'Gameplay',
  trackMode: 'tracked',
  lightingCue: CueType.Verse,
  beat,
})

function cueRaising(effects: YargEffectDefinition[], raises?: Raise[]): LightingNodeCue {
  const registry = new EffectRegistry()
  for (const effect of effects) registry.registerEffect(effect.id, EffectCompiler.compile(effect))
  const definition = lookCue(raises ?? effects.map((effect) => ({ effectId: effect.id })))
  return new LightingNodeCue('g', NodeCueCompiler.compileCue(definition, 'yarg'), registry)
}

/** Waits one sequencer frame of real time, so timers the engine set for the next frame run. */
const nextFrame = (sequencer: { getFrameIntervalMs: () => number }): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, sequencer.getFrameIntervalMs() + 1))

describe('persistent effect raisers', () => {
  let h: SequencerHarness | null = null
  let cue: LightingNodeCue | null = null
  let cap: ReturnType<typeof capEffectTriggers> | null = null

  afterEach(() => {
    cue?.onStopEveryRig()
    cue = null
    h?.cleanup()
    h = null
    cap?.restore()
    cap = null
  })

  it('hold one of two looks started in one frame on the same slot', async () => {
    h = createSequencerHarness({ frontCount: 2, backCount: 0 })
    cue = cueRaising([heldColour('red-hold', 'red', 200), heldColour('blue-hold', 'blue', 200)])
    cap = capEffectTriggers(CAP)
    const harness = h
    const frontLit = (): boolean =>
      harness.frontLightIds.every((id) => (harness.getLightState(id)?.intensity ?? 0) > 0)

    cue.execute(frame(), h.sequencer, h.lightManager)
    await nextMacrotask()

    expect(cap.count()).toBeLessThanOrEqual(4)
    h.advanceBy(20)
    expect(frontLit()).toBe(true)
  })

  it('keep the look holding the slot looping', async () => {
    h = createSequencerHarness({ frontCount: 2, backCount: 0 })
    cue = cueRaising([heldColour('red-hold', 'red', 200), heldColour('blue-hold', 'blue', 200)])
    cap = capEffectTriggers(CAP)
    const harness = h
    const frontLit = (): boolean =>
      harness.frontLightIds.every((id) => (harness.getLightState(id)?.intensity ?? 0) > 0)

    cue.execute(frame(), h.sequencer, h.lightManager)
    await nextMacrotask()
    const settled = cap.count()
    const dark: number[] = []
    for (let ms = 10; ms <= 1000; ms += 10) {
      h.advanceBy(10)
      await nextMacrotask()
      if (!frontLit()) dark.push(ms)
    }

    expect(dark).toEqual([])
    expect(cap.count() - settled).toBeGreaterThanOrEqual(4)
    expect(cap.count() - settled).toBeLessThanOrEqual(5)
  })

  it('bring a look back once a one-shot on its slot ends', async () => {
    h = createSequencerHarness({ frontCount: 2, backCount: 0 })
    cue = cueRaising(
      [heldColour('red-hold', 'red', 200), heldColour('blue-flash', 'blue', 100)],
      [{ effectId: 'red-hold' }, { effectId: 'blue-flash', on: 'beat', persistent: false }],
    )
    cap = capEffectTriggers(CAP)
    const harness = h
    const frontRed = (): boolean =>
      harness.frontLightIds.every((id) => (harness.getLightState(id)?.red ?? 0) > 0)
    const redAt: number[] = []

    for (let ms = 0; ms <= 500; ms += 10) {
      cue.execute(frame(ms === 50 ? 'Strong' : 'Off'), h.sequencer, h.lightManager)
      await nextFrame(h.sequencer)
      h.advanceBy(10)
      if (frontRed()) redAt.push(ms)
    }

    expect(redAt.some((ms) => ms > 50 && ms < 150)).toBe(false)
    expect(redAt.some((ms) => ms >= 200)).toBe(true)
  }, 30_000)

  it('keep the holder running when two looks raised on every call share a slot', async () => {
    h = createSequencerHarness({ frontCount: 2, backCount: 0 })
    cue = cueRaising(
      [heldColour('red-hold', 'red', 200), heldColour('blue-hold', 'blue', 200)],
      [
        { effectId: 'red-hold', on: 'cue-called' },
        { effectId: 'blue-hold', on: 'cue-called' },
      ],
    )
    cap = capEffectTriggers(CAP)

    for (let ms = 0; ms <= 1000; ms += 10) {
      cue.execute(frame(), h.sequencer, h.lightManager)
      await nextFrame(h.sequencer)
      h.advanceBy(10)
    }

    expect(cap.count()).toBeLessThanOrEqual(8)
  }, 30_000)
})
