/** @jest-environment jsdom */
import { describe, expect, it } from '@jest/globals'
import { renderHook } from '@testing-library/react'
import type {
  ActionNode,
  AudioCueLayerStyle,
  AudioNodeCueDefinition,
  LogicNode,
  NetNodeCueDefinition,
} from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import { createDefaultActionTiming } from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import { CueType } from '../../../../../photonics-dmx/cues/types/cueTypes'
import type { EditorNode } from '../lib/types'
import { useStrobeGroupWarnings } from './useStrobeGroupWarnings'

const editorNode = (payload: ActionNode | LogicNode): EditorNode => ({
  id: payload.id,
  position: { x: 0, y: 0 },
  data: { kind: payload.type, payload, label: payload.id },
})

const strobeLights: LogicNode = {
  id: 'lights',
  type: 'logic',
  logicType: 'config-data',
  dataProperty: 'strobe-lights-array',
  assignTo: 'lights',
}

const flash: ActionNode = {
  id: 'flash',
  type: 'action',
  label: 'Flash',
  effectType: 'set-color',
  target: {
    groups: { source: 'literal', value: 'front,strobe' },
    filter: { source: 'literal', value: 'all' },
  },
  timing: createDefaultActionTiming(),
}

const netCue = (cueType: CueType): NetNodeCueDefinition => ({
  id: 'c',
  name: 'Frenzy Flash',
  kind: 'lighting',
  cueType,
  style: 'primary',
  nodes: { events: [], actions: [] },
  connections: [],
})

const audioCue = (style: AudioCueLayerStyle): AudioNodeCueDefinition => ({
  id: 'a',
  name: 'Flash Look',
  kind: 'lighting',
  cueTypeId: 'flash-look',
  style,
  nodes: { events: [], actions: [] },
  connections: [],
})

const motionCue: NetNodeCueDefinition = {
  id: 'm',
  name: 'Strobe Row Sweep',
  kind: 'motion',
  nodes: { events: [], actions: [] },
  connections: [],
}

describe('useStrobeGroupWarnings', () => {
  const nodes = [editorNode(strobeLights), editorNode(flash)]

  it('marks each node that names the strobe group in a look', () => {
    const { result } = renderHook(() => useStrobeGroupWarnings(nodes, netCue(CueType.Frenzy)))

    expect([...result.current.warningNodeIds]).toEqual(['flash', 'lights'])
    expect(result.current.warningMessages).toEqual([
      "cue 'Frenzy Flash': action 'Flash' names the strobe group, which only a strobe cue lights, so it lights nothing there.",
      "cue 'Frenzy Flash': config-data 'lights' names the strobe group, which only a strobe cue lights, so it lights nothing there.",
    ])
  })

  it('marks the nodes of an audio look', () => {
    const { result } = renderHook(() => useStrobeGroupWarnings(nodes, audioCue('primary')))

    expect(result.current.warningNodeIds.size).toBe(2)
  })

  it.each([
    ['a YARG strobe cue', netCue(CueType.Strobe_Fast)],
    ['an audio strobe-style cue', audioCue('strobe')],
    ['a motion cue', motionCue],
    ['no cue', null],
  ])('marks nothing in %s', (_, cue) => {
    const { result } = renderHook(() => useStrobeGroupWarnings(nodes, cue))

    expect(result.current).toEqual({ warningNodeIds: new Set(), warningMessages: [] })
  })
})
