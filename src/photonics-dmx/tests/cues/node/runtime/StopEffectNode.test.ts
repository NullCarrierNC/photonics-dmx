/**
 * The stop-effect node, run against a controller that holds every effect's completion so the
 * suite decides when a run ends or loses its slots.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NodeExecutionEngine } from '../../../../cues/node/runtime/NodeExecutionEngine'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { EffectCompiler } from '../../../../cues/node/compiler/EffectCompiler'
import { EffectRegistry } from '../../../../cues/node/runtime/EffectRegistry'
import type {
  ActionNode,
  LogicNode,
  NetEventNode,
  NetNodeCueDefinition,
  YargEffectDefinition,
} from '../../../../cues/types/nodeCueTypes'
import { CueType, type CueData } from '../../../../cues/types/cueTypes'
import type { DmxLightManager } from '../../../../controllers/DmxLightManager'
import type { VariableValue } from '../../../../cues/node/runtime/executionTypes'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import {
  fakeLightingController,
  type FakeLightingController,
} from '../../../helpers/fakeLightingController'

/** The idle callback is queued as a microtask, so let it run before asserting on it. */
const flushIdle = (): Promise<void> => Promise.resolve()

const EFFECT_ID = 'looping-effect'
const RAISER_ID = 'raiser-1'
const CUE_ID = 'test-group:stop-cue'

const lit = <T extends string | number>(value: T) => ({ source: 'literal' as const, value })

/** One blocking set-color on layer 5 of the front lights, held until the suite completes it. */
const blockingEffect = (): YargEffectDefinition =>
  ({
    id: EFFECT_ID,
    mode: 'yarg',
    name: 'Looping Effect',
    nodes: {
      events: [],
      actions: [
        {
          id: 'effect-action',
          type: 'action',
          effectType: 'set-color',
          target: { groups: lit('front'), filter: lit('all') },
          color: { name: lit('blue'), brightness: lit('medium'), blendMode: lit('replace') },
          timing: {
            waitForCondition: lit('none'),
            waitForTime: lit(0),
            duration: lit(50),
            waitUntilCondition: lit('beat'),
            waitUntilTime: lit(0),
            easing: lit('linear'),
            level: lit(1),
          },
          layer: lit(5),
        },
      ],
      effectListeners: [{ id: 'effect-listener', type: 'effect-listener' }],
    },
    connections: [{ from: 'effect-listener', to: 'effect-action' }],
  }) as unknown as YargEffectDefinition

/** A non-blocking set-color on layer 5 of the front lights. */
const colorAction = (id: string): ActionNode =>
  ({
    id,
    type: 'action',
    effectType: 'set-color',
    target: { groups: lit('front'), filter: lit('all') },
    color: { name: lit('red'), brightness: lit('low'), blendMode: lit('replace') },
    timing: {
      waitForCondition: lit('none'),
      waitForTime: lit(0),
      duration: lit(200),
      waitUntilCondition: lit('none'),
      waitUntilTime: lit(0),
      easing: lit('linear'),
      level: lit(1),
    },
    layer: lit(5),
  }) as unknown as ActionNode

const stopNode = (raiserId = RAISER_ID): LogicNode => ({
  id: 'stop',
  type: 'logic',
  logicType: 'stop-effect',
  raiserId,
})

const persistentRaiser = {
  id: RAISER_ID,
  type: 'effect-raiser' as const,
  effectId: EFFECT_ID,
  isPersistent: true,
}

const onEvent: NetEventNode = { id: 'on', type: 'event', eventType: 'cue-started' }
const offEvent: NetEventNode = { id: 'off', type: 'event', eventType: 'beat' }

/**
 * A cue raising the effect from `on` and stopping it from `off`, with a fade after the stop. Extra
 * nodes and connections join the ones given.
 */
const stopCue = (
  extra: {
    actions?: ActionNode[]
    logic?: LogicNode[]
    effectRaisers?: Array<typeof persistentRaiser>
    connections?: Array<{ from: string; to: string; fromPort?: string }>
    raiseFromOn?: boolean
  } = {},
) => {
  const definition = {
    id: 'stop-cue',
    name: 'Stop Cue',
    kind: 'lighting',
    cueType: CueType.Default,
    style: 'primary',
    nodes: {
      events: [onEvent, offEvent],
      actions: [colorAction('fade'), ...(extra.actions ?? [])],
      logic: [stopNode(), ...(extra.logic ?? [])],
      effectRaisers: [persistentRaiser, ...(extra.effectRaisers ?? [])],
    },
    connections: [
      ...(extra.raiseFromOn === false ? [] : [{ from: 'on', to: RAISER_ID }]),
      { from: 'off', to: 'stop' },
      { from: 'stop', to: 'fade' },
      ...(extra.connections ?? []),
    ],
  } as unknown as NetNodeCueDefinition
  return NodeCueCompiler.compileCue(definition, 'yarg')
}

const cueData = (): CueData =>
  ({
    beat: 'Strong',
    strobeState: 'Strobe_Off',
    lightingCue: 'default',
    venueSize: 'Small',
  }) as unknown as CueData

describe('the stop-effect node', () => {
  let sequencer: FakeLightingController
  let lightManager: DmxLightManager
  /**
   * Ends each effect run, oldest first, as the sequencer does: `cancelled` when another effect
   * took its slots. A run whose callback was removed hears nothing.
   */
  let effectRuns: Array<(cancelled: boolean) => void>

  beforeEach(() => {
    effectRuns = []
    const removed = new Set<string>()
    const holdCallback = (
      name: string,
      _effect: unknown,
      callback: (cancelled: boolean) => void,
    ): boolean => {
      effectRuns.push((cancelled) => {
        if (!removed.has(name)) callback(cancelled)
      })
      return true
    }
    sequencer = fakeLightingController({
      addEffectUnblockedNameWithCallback: holdCallback,
      setEffectUnblockedNameWithCallback: holdCallback,
      removeEffectCallback: (name) => {
        removed.add(name)
      },
    })
    lightManager = {
      getLights: jest.fn().mockReturnValue([
        { id: 'front-1', position: 1, group: 'front', config: {} },
        { id: 'front-2', position: 2, group: 'front', config: {} },
      ]),
    } as unknown as DmxLightManager
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  const makeEngine = (
    compiled: ReturnType<typeof stopCue>,
    groupLevelVarStore = new Map<string, VariableValue>(),
  ): NodeExecutionEngine => {
    const registry = new EffectRegistry()
    registry.registerEffect(EFFECT_ID, EffectCompiler.compile(blockingEffect()))
    return new NodeExecutionEngine(
      compiled,
      CUE_ID,
      sequencer,
      lightManager,
      noopRuntimeBroadcaster(),
      new Map(),
      groupLevelVarStore,
      registry,
    )
  }

  /** Every effect name the raised engines submitted, one per run. */
  const raisedNames = (): string[] =>
    [
      ...sequencer.addEffectUnblockedNameWithCallback.mock.calls,
      ...sequencer.setEffectUnblockedNameWithCallback.mock.calls,
    ].map((call) => call[0])

  /** Non-blocking cue actions submit through addEffect or setEffectUnblockedName. */
  const cueActionNames = (): string[] =>
    [...sequencer.addEffect.mock.calls, ...sequencer.setEffectUnblockedName.mock.calls].map(
      (call) => call[0],
    )

  const removedNames = (): string[] => sequencer.removeEffect.mock.calls.map((call) => call[0])

  describe('on a persistent raiser', () => {
    it('ends the loop that re-runs the effect on idle', async () => {
      const engine = makeEngine(stopCue())
      engine.startExecution(onEvent, cueData())
      effectRuns[0](false)
      await flushIdle()
      expect(effectRuns).toHaveLength(2)

      engine.startExecution(offEvent, cueData())
      effectRuns[1](false)
      await flushIdle()

      expect(effectRuns).toHaveLength(2)
      expect(cueActionNames()).toEqual([`${CUE_ID}:fade`])
    })

    it('ends the loop when the stop lands between a run ending and its idle', async () => {
      const engine = makeEngine(stopCue())
      engine.startExecution(onEvent, cueData())

      effectRuns[0](false)
      engine.startExecution(offEvent, cueData())
      await flushIdle()

      expect(effectRuns).toHaveLength(1)
    })

    it('ends the wait to run again once the slots it lost free', async () => {
      jest.useFakeTimers()
      let slotsFree = false
      sequencer.isLayerFreeForLight.mockImplementation(() => slotsFree)
      const engine = makeEngine(stopCue())
      engine.startExecution(onEvent, cueData())

      // Another effect takes the run's slots, so the raiser waits for them to free.
      effectRuns[0](true)
      await flushIdle()
      await jest.advanceTimersByTimeAsync(sequencer.getFrameIntervalMs() * 3)
      expect(sequencer.isLayerFreeForLight).toHaveBeenCalled()
      const checksBeforeStop = sequencer.isLayerFreeForLight.mock.calls.length

      engine.startExecution(offEvent, cueData())
      slotsFree = true
      await jest.advanceTimersByTimeAsync(sequencer.getFrameIntervalMs() * 10)

      expect(effectRuns).toHaveLength(1)
      expect(sequencer.isLayerFreeForLight.mock.calls.length).toBe(checksBeforeStop)
    })
  })

  describe('the look the effect leaves', () => {
    it('stays up through the stop and is removed when the cue is cancelled', async () => {
      const engine = makeEngine(stopCue())
      engine.startExecution(onEvent, cueData())
      const [raisedName] = raisedNames()

      engine.startExecution(offEvent, cueData())
      await flushIdle()
      expect(removedNames()).not.toContain(raisedName)
      expect(sequencer.removeEffectByLayer).not.toHaveBeenCalled()

      engine.cancelAll()
      expect(removedNames()).toContain(raisedName)
    })

    it('is handed on with the rest of the cue when the cue retires', async () => {
      const engine = makeEngine(stopCue())
      engine.startExecution(onEvent, cueData())
      const [raisedName] = raisedNames()

      engine.startExecution(offEvent, cueData())
      await flushIdle()
      const left = engine.cancelLeavingLook()

      expect(left.effects.get(raisedName)).toBe(5)
      expect(removedNames()).not.toContain(raisedName)
    })
  })

  it('carries on to the next nodes when the raiser has nothing running', async () => {
    const engine = makeEngine(stopCue({ raiseFromOn: false }))

    engine.startExecution(offEvent, cueData())
    await flushIdle()

    expect(effectRuns).toHaveLength(0)
    expect(cueActionNames()).toEqual([`${CUE_ID}:fade`])
    expect(removedNames()).toEqual([])
  })

  it('leaves running a raiser whose id is the named id with a colon suffix', async () => {
    const suffixed = { ...persistentRaiser, id: `${RAISER_ID}:1` }
    const engine = makeEngine(
      stopCue({ effectRaisers: [suffixed], connections: [{ from: 'on', to: suffixed.id }] }),
    )
    engine.startExecution(onEvent, cueData())
    expect(effectRuns).toHaveLength(2)

    engine.startExecution(offEvent, cueData())
    effectRuns[0](false)
    effectRuns[1](false)
    await flushIdle()

    expect(effectRuns).toHaveLength(3)
  })

  it('stops the effect in every for-each pass of a raiser inside a loop', async () => {
    const lights = new Map<string, VariableValue>([
      [
        'lights',
        {
          type: 'light-array',
          value: [
            { id: 'front-1', position: 1 },
            { id: 'front-2', position: 2 },
          ],
        },
      ],
    ])
    const loop = {
      id: 'loop',
      type: 'logic',
      logicType: 'for-each-light',
      sourceVariable: 'lights',
      currentLightVariable: 'light',
      currentIndexVariable: 'index',
    } as unknown as LogicNode
    const engine = makeEngine(
      stopCue({
        raiseFromOn: false,
        logic: [loop],
        connections: [
          { from: 'on', to: 'loop' },
          { from: 'loop', to: RAISER_ID, fromPort: 'each' },
        ],
      }),
      lights,
    )
    engine.startExecution(onEvent, cueData())
    expect(effectRuns).toHaveLength(2)
    const passNames = raisedNames()

    engine.startExecution(offEvent, cueData())
    effectRuns[0](false)
    effectRuns[1](false)
    await flushIdle()

    expect(effectRuns).toHaveLength(2)
    engine.cancelAll()
    expect(removedNames()).toEqual(expect.arrayContaining(passNames))
  })

  describe('on a raiser holding its context open', () => {
    const holdingCue = () =>
      stopCue({
        actions: [colorAction('tail')],
        connections: [{ from: RAISER_ID, to: 'tail' }],
      })

    it('releases the hold without running the nodes after the raiser', async () => {
      const engine = makeEngine(holdingCue())
      engine.startExecution(onEvent, cueData())
      expect(engine.getExecutionState().activeContexts.map((c) => c.eventNodeId)).toEqual(['on'])

      engine.startExecution(offEvent, cueData())
      await flushIdle()

      expect(engine.getExecutionState().activeContexts).toEqual([])
      expect(cueActionNames()).toEqual([`${CUE_ID}:fade`])
    })

    it('releases the hold when the stop lands between a run ending and its idle', async () => {
      const engine = makeEngine(holdingCue())
      engine.startExecution(onEvent, cueData())

      effectRuns[0](false)
      engine.startExecution(offEvent, cueData())
      await flushIdle()

      expect(engine.getExecutionState().activeContexts).toEqual([])
      expect(cueActionNames()).toEqual([`${CUE_ID}:fade`])
      expect(effectRuns).toHaveLength(1)
    })
  })
})
