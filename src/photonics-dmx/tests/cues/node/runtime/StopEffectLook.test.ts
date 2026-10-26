import { afterEach, describe, expect, it } from '@jest/globals'
import { createSequencerHarness, type SequencerHarness } from '../../../helpers/sequencerHarness'
import { capEffectTriggers, nextMacrotask } from '../../../helpers/effectTriggerCap'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { EffectCompiler } from '../../../../cues/node/compiler/EffectCompiler'
import { EffectRegistry } from '../../../../cues/node/runtime/EffectRegistry'
import { LightingNodeCue } from '../../../../cues/node/runtime/LightingNodeCue'
import { CueType, defaultCueData, type CueData } from '../../../../cues/types/cueTypes'
import type {
  ActionNode,
  NetNodeCueDefinition,
  YargEffectDefinition,
} from '../../../../cues/types/nodeCueTypes'

const lit = <T extends string | number>(value: T) => ({ source: 'literal' as const, value })

/** A set-color of the front lights on layer 5, `duration` ms in and held `holdMs` after. */
const frontColor = (id: string, color: string, duration: number, holdMs = 0): ActionNode =>
  ({
    id,
    type: 'action',
    effectType: 'set-color',
    target: { groups: lit('front'), filter: lit('all') },
    color: { name: lit(color), brightness: lit('high'), blendMode: lit('replace') },
    timing: {
      waitForCondition: lit('none'),
      waitForTime: lit(0),
      duration: lit(duration),
      waitUntilCondition: lit(holdMs > 0 ? 'delay' : 'none'),
      waitUntilTime: lit(holdMs),
      easing: lit('linear'),
      level: lit(1),
    },
    layer: lit(5),
  }) as unknown as ActionNode

/** Red held 200 ms, which a persistent raiser loops. */
const redHold: YargEffectDefinition = {
  id: 'red-hold',
  mode: 'yarg',
  name: 'Red Hold',
  nodes: {
    events: [],
    actions: [frontColor('red-hold-action', 'red', 0, 200)],
    effectListeners: [{ id: 'red-hold-entry', type: 'effect-listener' }],
  },
  connections: [{ from: 'red-hold-entry', to: 'red-hold-action' }],
}

/**
 * A secondary cue looping red from its start and stopping it on a beat, with a 400 ms fade to
 * blue on the same layer and lights after the stop when `fadeAfter` is set.
 */
function stoppingCue(fadeAfter: boolean): LightingNodeCue {
  const registry = new EffectRegistry()
  registry.registerEffect(redHold.id, EffectCompiler.compile(redHold))
  const definition: NetNodeCueDefinition = {
    id: 'stopper',
    name: 'Stopper',
    kind: 'lighting',
    cueType: CueType.Verse,
    style: 'secondary',
    nodes: {
      events: [
        { id: 'start', type: 'event', eventType: 'cue-started' },
        { id: 'beat', type: 'event', eventType: 'beat' },
      ],
      actions: fadeAfter ? [frontColor('to-blue', 'blue', 400)] : [],
      logic: [{ id: 'stop', type: 'logic', logicType: 'stop-effect', raiserId: 'loop' }],
      effectRaisers: [
        { id: 'loop', type: 'effect-raiser', effectId: redHold.id, isPersistent: true },
      ],
    },
    connections: [
      { from: 'start', to: 'loop' },
      { from: 'beat', to: 'stop' },
      ...(fadeAfter ? [{ from: 'stop', to: 'to-blue' }] : []),
    ],
  }
  return new LightingNodeCue('g', NodeCueCompiler.compileCue(definition, 'yarg'), registry)
}

const frame = (beat: CueData['beat'] = 'Off'): CueData => ({
  ...defaultCueData,
  currentScene: 'Gameplay',
  trackMode: 'tracked',
  lightingCue: CueType.Verse,
  beat,
})

describe('the look a stopped effect leaves', () => {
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

  /** Starts the cue, lets the red loop run a few passes, then stops it on a beat. */
  async function runAndStop(fadeAfter: boolean): Promise<SequencerHarness> {
    const harness = createSequencerHarness({ frontCount: 2, backCount: 0 })
    h = harness
    cue = stoppingCue(fadeAfter)
    cap = capEffectTriggers(1000)
    cue.execute(frame(), harness.sequencer, harness.lightManager)
    for (let ms = 0; ms < 500; ms += 10) {
      harness.advanceBy(10)
      await nextMacrotask()
    }
    expect(cap.count()).toBeGreaterThan(1)
    cue.execute(frame('Strong'), harness.sequencer, harness.lightManager)
    await nextMacrotask()
    return harness
  }

  const front = (harness: SequencerHarness) =>
    harness.frontLightIds.map((id) => harness.getLightState(id))

  it('is where an action on its layer and lights fades from', async () => {
    const harness = await runAndStop(true)
    const triggersAtStop = cap!.count()

    harness.advanceBy(200)
    await nextMacrotask()
    for (const light of front(harness)) {
      expect(light?.red).toBeGreaterThan(0)
      expect(light?.blue).toBeGreaterThan(0)
    }

    // Once the fade has landed the loop stays stopped, so red never comes back on the free slot.
    for (let ms = 210; ms <= 1500; ms += 10) {
      harness.advanceBy(10)
      await nextMacrotask()
      if (ms > 400) for (const light of front(harness)) expect(light?.red ?? 0).toBe(0)
    }
    expect(cap!.count()).toBe(triggersAtStop)
  })

  it('stays up through the stop and goes when the cue stops', async () => {
    const harness = await runAndStop(false)

    harness.advanceBy(20)
    await nextMacrotask()
    for (const light of front(harness)) expect(light?.red).toBeGreaterThan(0)

    cue!.onStopEveryRig()
    cue = null
    harness.advanceBy(20)
    for (const light of front(harness)) expect(light?.red ?? 0).toBe(0)
  })
})
