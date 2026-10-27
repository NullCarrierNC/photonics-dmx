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

/** A set-color of `group` on `layer`, `duration` ms in and held `holdMs` after. */
const setColor =
  (group: 'front' | 'back', layer: number) =>
  (id: string, color: string, duration: number, holdMs = 0): ActionNode =>
    ({
      id,
      type: 'action',
      effectType: 'set-color',
      target: { groups: lit(group), filter: lit('all') },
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
      layer: lit(layer),
    }) as unknown as ActionNode
const frontColor = setColor('front', 5)
const backColor = setColor('back', 6)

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

/** The back lights green for 100 ms then dark for 100 ms, which a persistent raiser loops. */
const backBlink: YargEffectDefinition = {
  id: 'back-blink',
  mode: 'yarg',
  name: 'Back Blink',
  nodes: {
    events: [],
    actions: [backColor('blink-green', 'green', 0, 100), backColor('blink-dark', 'black', 0, 100)],
    effectListeners: [{ id: 'back-blink-entry', type: 'effect-listener' }],
  },
  connections: [
    { from: 'back-blink-entry', to: 'blink-green' },
    { from: 'blink-green', to: 'blink-dark' },
  ],
}

/**
 * A secondary cue looping red from its start as raiser `loop` and stopping it on a beat, with a
 * 400 ms fade to blue on the same layer and lights after the stop when `fadeAfter` is set, and the
 * back lights blinking from a second raiser, `loop2`, when `secondLoop` is set.
 */
function stoppingCue({ fadeAfter = false, secondLoop = false } = {}): LightingNodeCue {
  const registry = new EffectRegistry()
  registry.registerEffect(redHold.id, EffectCompiler.compile(redHold))
  registry.registerEffect(backBlink.id, EffectCompiler.compile(backBlink))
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
        ...(secondLoop
          ? [
              {
                id: 'loop2',
                type: 'effect-raiser' as const,
                effectId: backBlink.id,
                isPersistent: true,
              },
            ]
          : []),
      ],
    },
    connections: [
      { from: 'start', to: 'loop' },
      ...(secondLoop ? [{ from: 'start', to: 'loop2' }] : []),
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
  async function runAndStop(options: Parameters<typeof stoppingCue>[0]): Promise<SequencerHarness> {
    const harness = createSequencerHarness({ frontCount: 2, backCount: 2 })
    h = harness
    cue = stoppingCue(options)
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
  const back = (harness: SequencerHarness) =>
    harness.backLightIds.map((id) => harness.getLightState(id))

  it('is where an action on its layer and lights fades from', async () => {
    const harness = await runAndStop({ fadeAfter: true })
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

  it("leaves the cue's other raiser running", async () => {
    const harness = await runAndStop({ secondLoop: true })

    // Past one blink, so the step a stop leaves in place has played out.
    const backGreens = new Set<number>()
    for (let ms = 10; ms <= 800; ms += 10) {
      harness.advanceBy(10)
      await nextMacrotask()
      if (ms > 250) for (const light of back(harness)) backGreens.add(light?.green ?? 0)
    }
    expect(backGreens.has(0)).toBe(true)
    expect([...backGreens].some((green) => green > 0)).toBe(true)
  })

  it('stays up through the stop and goes when the cue stops', async () => {
    const harness = await runAndStop({})

    harness.advanceBy(20)
    await nextMacrotask()
    for (const light of front(harness)) expect(light?.red).toBeGreaterThan(0)

    cue!.onStopEveryRig()
    cue = null
    harness.advanceBy(20)
    for (const light of front(harness)) expect(light?.red ?? 0).toBe(0)
  })
})
