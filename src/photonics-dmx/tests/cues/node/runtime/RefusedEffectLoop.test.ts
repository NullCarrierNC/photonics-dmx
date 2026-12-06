import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { EffectExecutionEngine } from '../../../../cues/node/runtime/EffectExecutionEngine'
import { EffectCompiler } from '../../../../cues/node/compiler/EffectCompiler'
import type {
  ActionNode,
  NetLightingNodeCueDefinition,
  ValueSource,
  YargEffectDefinition,
} from '../../../../cues/types/nodeCueTypes'
import { CueType, defaultCueData } from '../../../../cues/types/cueTypes'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { LightingNodeCue } from '../../../../cues/node/runtime/LightingNodeCue'
import { createSequencerHarness, type SequencerHarness } from '../../../helpers/sequencerHarness'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { UnknownValueWarnings } from '../../../../cues/node/runtime/valueResolver'

const lit = (value: string | number): ValueSource => ({ source: 'literal', value })

const action = (id: string, color: string): ActionNode => ({
  id,
  type: 'action',
  effectType: 'set-color',
  target: { groups: lit('front'), filter: lit('all') },
  color: { name: lit(color), brightness: lit('high'), blendMode: lit('replace') },
  layer: lit(1),
  timing: {
    waitForCondition: lit('none'),
    waitForTime: lit(0),
    duration: lit(50),
    waitUntilCondition: lit('delay'),
    waitUntilTime: lit(100),
  },
})

const aim = (id: string, pan: number, tilt: number): ActionNode => ({
  id,
  type: 'action',
  effectType: 'set-position',
  target: { groups: lit('front'), filter: lit('all') },
  position: { mode: 'absolute', pan: lit(pan), tilt: lit(tilt) },
  layer: lit(120),
  timing: {
    waitForCondition: lit('none'),
    waitForTime: lit(0),
    duration: lit(0),
    waitUntilCondition: lit('delay'),
    waitUntilTime: lit(100),
  },
})

/** Two blocking actions that run each other forever, paced only by their own waits. */
const loopingEffect = {
  id: 'loop-effect',
  mode: 'yarg',
  name: 'loop',
  description: '',
  connections: [
    { from: 'listener-1', to: 'a1' },
    { from: 'a1', to: 'a2' },
    { from: 'a2', to: 'a1' },
  ],
  layout: { nodePositions: {} },
  nodes: {
    events: [],
    actions: [action('a1', 'red'), action('a2', 'blue')],
    logic: [],
    eventRaisers: [],
    eventListeners: [],
    effectListeners: [
      { id: 'listener-1', type: 'effect-listener', label: 'Entry', outputs: ['a1'] },
    ],
  },
} as unknown as YargEffectDefinition

const loopOf = (actions: ActionNode[]): YargEffectDefinition => ({
  ...loopingEffect,
  nodes: { ...loopingEffect.nodes, actions },
})

describe('an effect action loop the sequencer refuses', () => {
  let h: SequencerHarness | null = null

  afterEach(() => {
    h?.cleanup()
    h = null
    jest.useRealTimers()
  })

  it('advances one step per timer tick through a timed blackout', () => {
    jest.useFakeTimers()
    h = createSequencerHarness({ frontCount: 2, backCount: 0 })
    let submissions = 0
    const submit = h.sequencer.addEffectUnblockedNameWithCallback.bind(h.sequencer)
    h.sequencer.addEffectUnblockedNameWithCallback = ((...args: Parameters<typeof submit>) => {
      submissions++
      return submit(...args)
    }) as typeof submit
    void h.sequencer.blackout(500)
    const engine = new EffectExecutionEngine(
      EffectCompiler.compile(loopingEffect as never),
      h.sequencer,
      h.lightManager,
      noopRuntimeBroadcaster(),
      new Map(),
      { ...defaultCueData },
      { callerMode: 'yarg', unknownValues: new UnknownValueWarnings('test', true) },
    )

    try {
      engine.triggerEffect({ ...defaultCueData })
      expect(submissions).toBe(1)
      jest.advanceTimersByTime(0)
      expect(submissions).toBe(2)
    } finally {
      engine.cancelAll()
    }
  })

  it('carries a blocking set-position loop on once a timed blackout lands', async () => {
    jest.useFakeTimers()
    h = createSequencerHarness({ frontCount: 1, backCount: 0, movingHead: true })
    void h.sequencer.blackout(200)
    const engine = new EffectExecutionEngine(
      EffectCompiler.compile(loopOf([aim('a1', 20, 40), aim('a2', 80, 60)])),
      h.sequencer,
      h.lightManager,
      noopRuntimeBroadcaster(),
      new Map(),
      { ...defaultCueData },
      { callerMode: 'yarg', unknownValues: new UnknownValueWarnings('test', true) },
    )

    try {
      engine.triggerEffect({ ...defaultCueData })
      for (let elapsed = 0; elapsed < 400; elapsed += 10) {
        h.advanceBy(10)
        await jest.advanceTimersByTimeAsync(10)
      }
      expect(h.sequencer.isBlackoutActive()).toBe(false)
      expect([20, 80]).toContain(h.getLightState(h.frontLightIds[0])?.pan)
    } finally {
      engine.cancelAll()
    }
  })
})

describe("a cue's first move the sequencer refuses", () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  it('makes the move when the cue calls it again after a timed blackout lands', async () => {
    jest.useFakeTimers()
    const h = createSequencerHarness({ frontCount: 1, backCount: 0, movingHead: true })
    const definition: NetLightingNodeCueDefinition = {
      id: 'aim-cue',
      name: 'Aim',
      kind: 'lighting',
      cueType: CueType.Stomp,
      style: 'primary',
      nodes: {
        events: [{ id: 'called', type: 'event', eventType: 'cue-called' }],
        actions: [aim('aim', 30, 40)],
      },
      connections: [{ from: 'called', to: 'aim' }],
    }
    const cue = new LightingNodeCue('g', NodeCueCompiler.compileCue(definition, 'yarg'))
    const call = (): void => {
      void cue.execute({ ...defaultCueData }, h.sequencer, h.lightManager)
    }
    const run = async (ms: number): Promise<void> => {
      for (let elapsed = 0; elapsed < ms; elapsed += 10) {
        h.advanceBy(10)
        await jest.advanceTimersByTimeAsync(10)
      }
    }

    try {
      void h.sequencer.blackout(100)
      call()
      await run(300)
      call()
      await run(50)

      expect(h.sequencer.isBlackoutActive()).toBe(false)
      expect(h.getLightState(h.frontLightIds[0])).toMatchObject({ pan: 30, tilt: 40 })
    } finally {
      cue.onStopEveryRig?.()
      h.cleanup()
    }
  })
})
