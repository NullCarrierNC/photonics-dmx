/**
 * A rig with no lights in a group is a valid setup, so a node reading that group resolves to
 * nothing usable on every pass. These tests cover the once-per-rig warning, its per-rig
 * attribution, and evaluation carrying on to the downstream nodes.
 */
import { jest } from '@jest/globals'
import {
  evaluateLogicNode,
  type LogicNodeEvaluatorContext,
} from '../../../../cues/node/runtime/logicNodeEvaluator'
import { ExecutionContext } from '../../../../cues/node/runtime/ExecutionContext'
import { UnknownValueWarnings } from '../../../../cues/node/runtime/valueResolver'
import type { VariableValue } from '../../../../cues/node/runtime/executionTypes'
import type { DmxLightManager } from '../../../../controllers/DmxLightManager'
import { createMockTrackedLight } from '../../../helpers/testFixtures'
import type {
  Connection,
  CueDataLogicNode,
  LightsFromIndexLogicNode,
  LogicNode,
  NetEventNode,
} from '../../../../cues/types/nodeCueTypes'
import type { CueData } from '../../../../cues/types/cueTypes'

/** Evaluator wired to one cue, with `backLights` declared and left empty. */
function harness(options: { cueId?: string; rigLabel?: string; rigId?: string } = {}) {
  const cueStore = new Map<string, VariableValue>()
  const groupStore = new Map<string, VariableValue>()
  cueStore.set('backLights', { type: 'light-array', value: [] })

  const event: NetEventNode = { id: 'ev', type: 'event', eventType: 'cue-started' }
  const context = new ExecutionContext(
    event,
    {} as CueData,
    cueStore,
    groupStore,
    new UnknownValueWarnings('test', false),
  )

  const evalCtx: LogicNodeEvaluatorContext = {
    cueId: options.cueId ?? 'yarg-fade:cue-fade-frenzy',
    mode: 'yarg',
    lightManager: {
      rigLabel: options.rigLabel ?? '',
      rigId: options.rigId ?? '',
    } as unknown as DmxLightManager,
    cueLevelVarStore: cueStore,
    groupLevelVarStore: groupStore,
    variableDefinitions: [
      { name: 'backLights', type: 'light-array', scope: 'cue', initialValue: [] },
      { name: 'curBpick', type: 'light-array', scope: 'cue', initialValue: [] },
    ],
    executeNode: () => {},
  }

  const edges: Connection[] = [{ from: 'bpick', to: 'downstream' }]
  const run = (nodeId: string) =>
    evaluateLogicNode(pickFromEmpty(nodeId), nodeId, edges, context, evalCtx)
  const evaluate = (node: LogicNode, nodeEdges: Connection[]) =>
    evaluateLogicNode(node, node.id, nodeEdges, context, evalCtx)
  return { run, evaluate, cueStore }
}

const pickFromEmpty = (id: string): LightsFromIndexLogicNode => ({
  id,
  type: 'logic',
  logicType: 'lights-from-index',
  sourceVariable: 'backLights',
  index: { source: 'literal', value: 0 },
  assignTo: 'curBpick',
})

describe('lights-from-index against an empty group', () => {
  let warn: jest.SpiedFunction<typeof console.warn>

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
  })

  it('warns once however many times the node runs', () => {
    // Distinct node ids per test keep the module-level once-only set from crossing tests.
    const { run } = harness()

    run('warn-once-node')
    run('warn-once-node')
    run('warn-once-node')

    const emptyWarnings = warn.mock.calls.filter((call) =>
      String(call[0]).includes('source array is empty'),
    )
    expect(emptyWarnings).toHaveLength(1)
  })

  it('continues to the downstream nodes on every pass', () => {
    const { run } = harness()

    expect(run('continues-node')).toEqual(['downstream'])
    expect(run('continues-node')).toEqual(['downstream'])
  })

  it('warns separately for each rig and names the rig', () => {
    harness({ rigId: 'rig-a', rigLabel: 'Mix RGB&MH' }).run('per-rig-node')
    harness({ rigId: 'rig-b', rigLabel: '4 lights' }).run('per-rig-node')

    const emptyWarnings = warn.mock.calls
      .map((call) => String(call[0]))
      .filter((message) => message.includes('source array is empty'))

    expect(emptyWarnings).toHaveLength(2)
    expect(emptyWarnings[0]).toContain('[rig: Mix RGB&MH]')
    expect(emptyWarnings[1]).toContain('[rig: 4 lights]')
  })

  it('warns for both rigs when two rigs share a name', () => {
    // Rig names are not unique, so suppression keys on the id.
    harness({ rigId: 'rig-a', rigLabel: 'My Rig' }).run('shared-name-node')
    harness({ rigId: 'rig-b', rigLabel: 'My Rig' }).run('shared-name-node')

    const emptyWarnings = warn.mock.calls
      .map((call) => String(call[0]))
      .filter((message) => message.includes('source array is empty'))

    expect(emptyWarnings).toHaveLength(2)
  })
})

describe('lights-from-index indexed by a frame field the frame lacks', () => {
  let warn: jest.SpiedFunction<typeof console.warn>

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
  })

  it('warns that no index was found and continues downstream', () => {
    const { evaluate, cueStore } = harness()
    cueStore.set('backLights', {
      type: 'light-array',
      value: [createMockTrackedLight({ id: 'back-1', position: 1 })],
    })
    const readSection: CueDataLogicNode = {
      id: 'read-section',
      type: 'logic',
      logicType: 'cue-data',
      dataProperty: 'song-section',
      assignTo: 'section',
    }
    const pick: LightsFromIndexLogicNode = {
      id: 'pick-by-section',
      type: 'logic',
      logicType: 'lights-from-index',
      sourceVariable: 'backLights',
      index: { source: 'variable', name: 'section' },
      assignTo: 'curBpick',
    }
    const edges: Connection[] = [{ from: 'pick-by-section', to: 'downstream' }]

    evaluate(readSection, [])
    const next = evaluate(pick, edges)

    expect(next).toEqual(['downstream'])
    expect(warn.mock.calls.map((call) => String(call[0]))).toContainEqual(
      expect.stringContaining('lights-from-index node pick-by-section: no valid indices found'),
    )
  })
})
