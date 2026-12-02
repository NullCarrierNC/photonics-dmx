import { beforeEach, describe, expect, it } from '@jest/globals'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import type {
  AudioEventNode,
  AudioEventNodeUnion,
  AudioLightingNodeCueDefinition,
  ActionNode,
  LogicNode,
  NetEventNode,
  NetMotionNodeCueDefinition,
  NetNodeCueDefinition,
  NodeCueMode,
  VariableDefinition,
  VariableLogicNode,
  VariableScope,
} from '../../../../cues/types/nodeCueTypes'
import { CueType } from '../../../../cues/types/cueTypes'
import type { CueData } from '../../../../cues/types/cueTypes'
import type { AudioCueData } from '../../../../cues/types/audioCueTypes'
import type { BaseNodeCue } from '../../../../cues/node/runtime/BaseNodeCue'
import { LightingNodeCue } from '../../../../cues/node/runtime/LightingNodeCue'
import { MotionNodeCue } from '../../../../cues/node/runtime/MotionNodeCue'
import { AudioNodeCue } from '../../../../cues/node/runtime/AudioNodeCue'
import { CueSession } from '../../../../cues/node/runtime/CueSession'
import { ExecutionContext } from '../../../../cues/node/runtime/ExecutionContext'
import type { VariableValue } from '../../../../cues/node/runtime/executionTypes'
import {
  evaluateLogicNode,
  type LogicNodeEvaluatorContext,
} from '../../../../cues/node/runtime/logicNodeEvaluator'
import {
  getVariableStore,
  resolveNumber,
  UnknownValueWarnings,
} from '../../../../cues/node/runtime/valueResolver'
import { DmxLightManager } from '../../../../controllers/DmxLightManager'
import type { ILightingController } from '../../../../controllers/sequencer/interfaces'
import { DEFAULT_AUDIO_CONFIG } from '../../../../listeners/Audio/AudioConfig'
import { createMockLightingConfig } from '../../../helpers/testFixtures'
import { fakeLightingController } from '../../../helpers/fakeLightingController'
import { sessionOf } from '../../../helpers/nodeCueSession'
import { createSequencerHarness } from '../../../helpers/sequencerHarness'

const started: NetEventNode = { id: 'ev-start', type: 'event', eventType: 'cue-started' }

function numberVar(name: string, scope: VariableScope, initialValue = 0): VariableDefinition {
  return { name, type: 'number', scope, initialValue }
}

function setNumber(id: string, varName: string, value: number): VariableLogicNode {
  return {
    id,
    type: 'logic',
    logicType: 'variable',
    mode: 'set',
    varName,
    valueType: 'number',
    value: { source: 'literal', value },
  }
}

/** Lights `group` red. */
function colourAction(id: string, group: string): ActionNode {
  return {
    id,
    type: 'action',
    effectType: 'set-color',
    target: {
      groups: { source: 'literal', value: group },
      filter: { source: 'literal', value: 'all' },
    },
    color: {
      name: { source: 'literal', value: 'red' },
      brightness: { source: 'literal', value: 'high' },
      blendMode: { source: 'literal', value: 'replace' },
      opacity: { source: 'literal', value: 1 },
    },
    timing: {
      waitForCondition: { source: 'literal', value: 'none' },
      waitForTime: { source: 'literal', value: 0 },
      duration: { source: 'literal', value: 100 },
      waitUntilCondition: { source: 'literal', value: 'none' },
      waitUntilTime: { source: 'literal', value: 0 },
    },
    layer: { source: 'literal', value: 0 },
  }
}

/** A cue that writes `value` into `phase` when it starts. */
function writerCue(id: string, value: number, scope: VariableScope = 'cross-group') {
  const definition: NetNodeCueDefinition = {
    id,
    name: id,
    kind: 'lighting',
    cueType: CueType.Stomp,
    style: 'primary',
    nodes: { events: [started], actions: [], logic: [setNumber('set-phase', 'phase', value)] },
    connections: [{ from: 'ev-start', to: 'set-phase' }],
    variables: [numberVar('phase', scope)],
  }
  return definition
}

/** A cue that, when it starts, sets its own `seen` to 1 if `phase` reads `expected`. */
function readerCue(id: string, expected: number, scope: VariableScope = 'cross-group') {
  const definition: NetNodeCueDefinition = {
    id,
    name: id,
    kind: 'lighting',
    cueType: CueType.Silhouettes_Spotlight,
    style: 'primary',
    nodes: {
      events: [started],
      actions: [],
      logic: [
        {
          id: 'is-phase',
          type: 'logic',
          logicType: 'conditional',
          comparator: '==',
          left: { source: 'variable', name: 'phase' },
          right: { source: 'literal', value: expected },
        },
        setNumber('set-seen', 'seen', 1),
      ],
    },
    connections: [
      { from: 'ev-start', to: 'is-phase' },
      { from: 'is-phase', to: 'set-seen', fromPort: 'true' },
    ],
    variables: [numberVar('phase', scope), numberVar('seen', 'cue')],
  }
  return definition
}

/** A cue that only declares `phase`, seeded to `initialValue`. */
function declaringCue(id: string, initialValue: number): NetNodeCueDefinition {
  return {
    id,
    name: id,
    kind: 'lighting',
    cueType: CueType.Stomp,
    style: 'primary',
    nodes: { events: [started], actions: [], logic: [] },
    connections: [],
    variables: [numberVar('phase', 'cross-group', initialValue)],
  }
}

/** The cue, with a look it draws when it starts. */
function lightingCue(
  groupId: string,
  definition: NetNodeCueDefinition,
  mode: NodeCueMode = 'yarg',
): LightingNodeCue {
  const withLook: NetNodeCueDefinition = {
    ...definition,
    nodes: { ...definition.nodes, actions: [colourAction('look', 'front')] },
    connections: [...definition.connections, { from: 'ev-start', to: 'look' }],
  }
  return new LightingNodeCue(groupId, NodeCueCompiler.compileCue(withLook, mode))
}

/** Sweeps the front heads in a circle. */
function sweepAction(id: string): ActionNode {
  return {
    id,
    type: 'action',
    effectType: 'motion-pattern',
    target: {
      groups: { source: 'literal', value: 'front' },
      filter: { source: 'literal', value: 'all' },
    },
    motionPattern: {
      pattern: { source: 'literal', value: 'circle' },
      speed: { source: 'literal', value: 1 },
      size: { source: 'literal', value: 30 },
    },
    timing: {
      waitForCondition: { source: 'literal', value: 'none' },
      waitForTime: { source: 'literal', value: 0 },
      duration: { source: 'literal', value: 400 },
      waitUntilCondition: { source: 'literal', value: 'none' },
      waitUntilTime: { source: 'literal', value: 0 },
    },
    layer: { source: 'literal', value: 120 },
  }
}

/** The cue's graph as a motion program for `mode`, with a sweep it starts when it starts. */
function motionCue(
  groupId: string,
  definition: NetNodeCueDefinition,
  mode: NodeCueMode,
): MotionNodeCue {
  const { id, name, nodes, connections, variables } = definition
  const motion: NetMotionNodeCueDefinition = {
    id,
    name,
    kind: 'motion',
    nodes: { ...nodes, actions: [sweepAction('sweep')] },
    connections: [...connections, { from: 'ev-start', to: 'sweep' }],
    variables,
  }
  return new MotionNodeCue(groupId, NodeCueCompiler.compileCue(motion, mode))
}

const seen = (cue: BaseNodeCue, sequencer: ILightingController) =>
  sessionOf(cue, sequencer).getCueLevelVarStore().get('seen')?.value

describe('cross-group variables on lighting cues', () => {
  let lightManager: DmxLightManager
  const params = { beat: 'Strong', strobeState: 'Strobe_Off' } as CueData

  beforeEach(() => {
    lightManager = new DmxLightManager(createMockLightingConfig())
  })

  it('a cue reads what a cue in another group wrote on the same sequencer', () => {
    const writer = lightingCue('groupA', writerCue('cue-writer', 5))
    const reader = lightingCue('groupB', readerCue('cue-reader', 5))
    const sequencer = fakeLightingController()

    writer.execute(params, sequencer, lightManager)
    reader.execute(params, sequencer, lightManager)

    expect(seen(reader, sequencer)).toBe(1)
    expect(sessionOf(writer, sequencer).getCrossGroupVarStore()).toBe(
      sessionOf(reader, sequencer).getCrossGroupVarStore(),
    )
  })

  it('a cue-group variable of the same name stays with its own group', () => {
    const writer = lightingCue('groupA', writerCue('cue-writer', 5, 'cue-group'))
    const reader = lightingCue('groupB', readerCue('cue-reader', 5, 'cue-group'))
    const sequencer = fakeLightingController()

    writer.execute(params, sequencer, lightManager)
    reader.execute(params, sequencer, lightManager)

    expect(seen(reader, sequencer)).toBe(0)
    expect(sessionOf(reader, sequencer).getGroupLevelVarStore().get('phase')?.value).toBe(0)
  })

  it('keeps the value through a cue stop and the writer group being released', () => {
    const writer = lightingCue('groupA', writerCue('cue-writer', 5))
    const sequencer = fakeLightingController()
    writer.execute(params, sequencer, lightManager)

    writer.onStopEveryRig()
    writer.releaseGroup()
    const reader = lightingCue('groupB', readerCue('cue-reader', 5))
    reader.execute(params, sequencer, lightManager)

    expect(seen(reader, sequencer)).toBe(1)
  })

  it('a cue that starts again keeps the value another cue wrote', () => {
    const declarer = lightingCue('groupA', declaringCue('cue-declarer', 1))
    const writer = lightingCue('groupB', writerCue('cue-writer', 0))
    const sequencer = fakeLightingController()
    declarer.execute(params, sequencer, lightManager)
    writer.execute(params, sequencer, lightManager)

    declarer.onStopEveryRig()
    declarer.execute(params, sequencer, lightManager)

    expect(sessionOf(declarer, sequencer).getCrossGroupVarStore().get('phase')?.value).toBe(0)
  })

  it('keeps each rig to its own value', () => {
    const writer = lightingCue('groupA', writerCue('cue-writer', 5))
    const reader = lightingCue('groupB', readerCue('cue-reader', 5))
    const rigA = fakeLightingController()
    const rigB = fakeLightingController()

    writer.execute(params, rigA, lightManager)
    reader.execute(params, rigB, lightManager)

    expect(seen(reader, rigB)).toBe(0)
    expect(sessionOf(writer, rigA).getCrossGroupVarStore()).not.toBe(
      sessionOf(reader, rigB).getCrossGroupVarStore(),
    )
  })

  it('drops the value with the sequencer', () => {
    const writer = lightingCue('groupA', writerCue('cue-writer', 5))
    const sequencer = fakeLightingController()
    writer.execute(params, sequencer, lightManager)

    writer.releaseSequencer(sequencer)
    const reader = lightingCue('groupB', readerCue('cue-reader', 5))
    reader.execute(params, sequencer, lightManager)

    expect(seen(reader, sequencer)).toBe(0)
  })

  it.each([
    [1, 0],
    [0, 1],
  ])('seeds from the first cue to declare it (%p, then %p)', (first, second) => {
    const a = lightingCue('groupA', declaringCue('cue-a', first))
    const b = lightingCue('groupB', declaringCue('cue-b', second))
    const sequencer = fakeLightingController()

    a.execute(params, sequencer, lightManager)
    b.execute(params, sequencer, lightManager)

    expect(sessionOf(b, sequencer).getCrossGroupVarStore().get('phase')?.value).toBe(first)
  })
})

describe.each<NodeCueMode>(['yarg', 'rb3'])(
  'cross-group variables between %s lighting and motion cues',
  (mode) => {
    let lightManager: DmxLightManager
    const params = { beat: 'Strong', strobeState: 'Strobe_Off' } as CueData

    beforeEach(() => {
      lightManager = new DmxLightManager(createMockLightingConfig())
    })

    it('a motion cue reads what a lighting cue in another group wrote', () => {
      const writer = lightingCue('groupA', writerCue('cue-writer', 5), mode)
      const reader = motionCue('groupB', readerCue('motion-reader', 5), mode)
      const sequencer = fakeLightingController()

      writer.execute(params, sequencer, lightManager)
      reader.execute(params, sequencer, lightManager)

      expect(seen(reader, sequencer)).toBe(1)
      expect(sessionOf(reader, sequencer).getCrossGroupVarStore()).toBe(
        sessionOf(writer, sequencer).getCrossGroupVarStore(),
      )
    })

    it('a lighting cue reads what a motion cue in another group wrote', () => {
      const writer = motionCue('groupA', writerCue('motion-writer', 5), mode)
      const reader = lightingCue('groupB', readerCue('cue-reader', 5), mode)
      const sequencer = fakeLightingController()

      writer.execute(params, sequencer, lightManager)
      reader.execute(params, sequencer, lightManager)

      expect(seen(reader, sequencer)).toBe(1)
    })

    it('keeps the value through a motion cue stop', () => {
      const writer = motionCue('groupA', writerCue('motion-writer', 5), mode)
      const reader = lightingCue('groupB', readerCue('cue-reader', 5), mode)
      const sequencer = fakeLightingController()
      writer.execute(params, sequencer, lightManager)

      writer.onStopEveryRig()
      reader.execute(params, sequencer, lightManager)

      expect(seen(reader, sequencer)).toBe(1)
    })

    it('a motion cue-group variable stays with its own cue', () => {
      const writer = lightingCue('groupA', writerCue('cue-writer', 5, 'cue-group'), mode)
      const reader = motionCue('groupB', readerCue('motion-reader', 5, 'cue-group'), mode)
      const sequencer = fakeLightingController()

      writer.execute(params, sequencer, lightManager)
      reader.execute(params, sequencer, lightManager)

      expect(seen(reader, sequencer)).toBe(0)
    })

    it('keeps each rig to its own value', () => {
      const writer = lightingCue('groupA', writerCue('cue-writer', 5), mode)
      const reader = motionCue('groupB', readerCue('motion-reader', 5), mode)
      const rigA = fakeLightingController()
      const rigB = fakeLightingController()

      writer.execute(params, rigA, lightManager)
      reader.execute(params, rigB, lightManager)

      expect(seen(reader, rigB)).toBe(0)
    })

    it('drops the value with the sequencer when only a motion cue ran on it', () => {
      const writer = motionCue('groupA', writerCue('motion-writer', 5), mode)
      const sequencer = fakeLightingController()
      writer.execute(params, sequencer, lightManager)

      writer.releaseSequencer(sequencer)
      const reader = lightingCue('groupB', readerCue('cue-reader', 5), mode)
      reader.execute(params, sequencer, lightManager)

      expect(seen(reader, sequencer)).toBe(0)
    })
  },
)

describe('CueSession cross-group store', () => {
  it('routes each declared scope to its own store, keeping a value already there', () => {
    const group = new Map<string, VariableValue>()
    const cross = new Map<string, VariableValue>([['shared', { type: 'number', value: 7 }]])
    const session = new CueSession(group, cross)

    session.initializeVariables(
      [
        numberVar('own', 'cue', 1),
        numberVar('team', 'cue-group', 2),
        numberVar('shared', 'cross-group', 3),
      ],
      [],
    )

    expect(session.getCueLevelVarStore().get('own')?.value).toBe(1)
    expect(group.get('team')?.value).toBe(2)
    expect(cross.get('shared')?.value).toBe(7)
    expect(group.has('shared')).toBe(false)
  })

  it('keeps the cross-group store through a cue-level reset and a stop', () => {
    const cross = new Map<string, VariableValue>()
    const session = new CueSession(new Map(), cross)
    const variables = [numberVar('shared', 'cross-group', 3)]
    session.initializeVariables(variables, [])
    cross.set('shared', { type: 'number', value: 9 })

    session.resetCueLevelVariables(variables)
    session.resetForStop()
    session.initializeVariables(variables, [])

    expect(cross.get('shared')?.value).toBe(9)
  })

  it('owns a private cross-group store when given none', () => {
    expect(new CueSession(new Map()).getCrossGroupVarStore()).not.toBe(
      new CueSession(new Map()).getCrossGroupVarStore(),
    )
  })
})

describe('declared-scope routing', () => {
  const stores = () => ({
    cue: new Map<string, VariableValue>([['v', { type: 'number', value: 1 }]]),
    group: new Map<string, VariableValue>([['v', { type: 'number', value: 2 }]]),
    cross: new Map<string, VariableValue>([['v', { type: 'number', value: 3 }]]),
  })

  const contextOver = (s: ReturnType<typeof stores>) =>
    new ExecutionContext(
      started,
      {} as CueData,
      s.cue,
      s.group,
      new UnknownValueWarnings('test', false),
      s.cross,
    )

  it.each([
    ['cue', 'cue'],
    ['cue-group', 'group'],
    ['cross-group', 'cross'],
  ] as const)('a %s variable lives in the %s store', (scope, store) => {
    const s = stores()

    expect(getVariableStore('v', [{ name: 'v', scope }], s.cue, s.group, s.cross)).toBe(s[store])
  })

  it('an undeclared variable lives in the group store', () => {
    const s = stores()

    expect(getVariableStore('v', [], s.cue, s.group, s.cross)).toBe(s.group)
  })

  it.each([
    ['cue', 1],
    ['cue-group', 2],
    ['cross-group', 3],
  ] as const)('reads a %s variable from its declared store', (scope, expected) => {
    const s = stores()

    expect(
      resolveNumber({ source: 'variable', name: 'v' }, contextOver(s), [{ name: 'v', scope }]),
    ).toBe(expected)
  })

  it('without declarations reads the cue store, then the group store, then the cross store', () => {
    const s = stores()
    const read = () => resolveNumber({ source: 'variable', name: 'v' }, contextOver(s))

    expect(read()).toBe(1)
    s.cue.delete('v')
    expect(read()).toBe(2)
    s.group.delete('v')
    expect(read()).toBe(3)
  })

  it('a set-variable node writes a cross-group variable into the cross store', () => {
    const s = { cue: new Map(), group: new Map(), cross: new Map() } as ReturnType<typeof stores>
    const variableDefinitions = [numberVar('v', 'cross-group')]
    const evaluatorContext: LogicNodeEvaluatorContext = {
      cueId: 'g:c',
      mode: 'yarg',
      cueLevelVarStore: s.cue,
      groupLevelVarStore: s.group,
      variableDefinitions,
      executeNode: () => {},
    }
    const node: LogicNode = setNumber('set-v', 'v', 4)

    evaluateLogicNode(node, node.id, [], contextOver(s), evaluatorContext)

    expect(s.cross.get('v')?.value).toBe(4)
    expect(s.group.has('v')).toBe(false)
  })
})

describe('cross-group variables on audio cues', () => {
  const audioData = (energy: number): AudioCueData => ({
    timestamp: 0,
    executionCount: 1,
    audioData: { timestamp: 0, overallLevel: energy, bpm: 120, beatDetected: false, energy },
    config: DEFAULT_AUDIO_CONFIG,
    enabledBandCount: 0,
  })

  /** Opens the gate when it starts. */
  const opener: AudioLightingNodeCueDefinition = {
    kind: 'lighting',
    id: 'gate-opener',
    cueTypeId: 'gate-opener',
    name: 'Gate opener',
    style: 'primary',
    variables: [numberVar('gate', 'cross-group')],
    nodes: {
      events: [{ id: 'ev-start', type: 'event', eventType: 'cue-started' } as AudioEventNode],
      actions: [colourAction('back-look', 'back')],
      logic: [setNumber('open', 'gate', 1)],
    },
    connections: [
      { from: 'ev-start', to: 'open' },
      { from: 'ev-start', to: 'back-look' },
    ],
    layout: { nodePositions: {} },
  }

  /** Lights the front while the gate is open. */
  const gated: AudioLightingNodeCueDefinition = {
    kind: 'lighting',
    id: 'gated',
    cueTypeId: 'gated',
    name: 'Gated',
    style: 'primary',
    variables: [numberVar('gate', 'cross-group')],
    nodes: {
      events: [
        {
          id: 'ev-energy',
          type: 'event',
          eventType: 'audio-energy',
          threshold: 0.3,
          triggerMode: 'level',
        } as AudioEventNode,
      ],
      actions: [colourAction('sc1', 'front')],
      logic: [
        {
          id: 'is-open',
          type: 'logic',
          logicType: 'conditional',
          comparator: '>=',
          left: { source: 'variable', name: 'gate' },
          right: { source: 'literal', value: 1 },
        },
      ],
    },
    connections: [
      { from: 'ev-energy', to: 'is-open' },
      { from: 'is-open', to: 'sc1', fromPort: 'true' },
    ],
    layout: { nodePositions: {} },
  }

  const audioCue = (groupId: string, definition: AudioLightingNodeCueDefinition) =>
    new AudioNodeCue(groupId, NodeCueCompiler.compileCue<AudioEventNodeUnion>(definition, 'audio'))

  it('a cue reads what a cue in another group wrote on the same sequencer', async () => {
    const h = createSequencerHarness({ frontCount: 2, backCount: 1 })
    const openerCue = audioCue('groupA', opener)
    const gatedCue = audioCue('groupB', gated)

    try {
      await openerCue.execute(audioData(0.8), h.sequencer, h.lightManager)
      await gatedCue.execute(audioData(0.8), h.sequencer, h.lightManager)
      h.advanceBy(20)

      expect(h.getLightState(h.frontLightIds[0])?.red ?? 0).toBeGreaterThan(0)
    } finally {
      openerCue.stopAndClearEffects()
      gatedCue.stopAndClearEffects()
      openerCue.releaseSequencer(h.sequencer)
      gatedCue.releaseSequencer(h.sequencer)
      h.cleanup()
    }
  })

  it('keeps each rig to its own value', async () => {
    const rigA = createSequencerHarness({ frontCount: 2, backCount: 1 })
    const rigB = createSequencerHarness({ frontCount: 2, backCount: 1 })
    const openerCue = audioCue('groupA', opener)
    const gatedCue = audioCue('groupB', gated)

    try {
      await openerCue.execute(audioData(0.8), rigA.sequencer, rigA.lightManager)
      await gatedCue.execute(audioData(0.8), rigB.sequencer, rigB.lightManager)
      rigB.advanceBy(20)

      expect(rigB.getLightState(rigB.frontLightIds[0])?.red ?? 0).toBe(0)
    } finally {
      openerCue.stopAndClearEffects()
      gatedCue.stopAndClearEffects()
      openerCue.releaseSequencer(rigA.sequencer)
      gatedCue.releaseSequencer(rigB.sequencer)
      rigA.cleanup()
      rigB.cleanup()
    }
  })
})
