/** @jest-environment jsdom */
import { describe, expect, it } from '@jest/globals'
import { renderHook } from '@testing-library/react'
import type {
  EffectRaiserNode,
  NetNodeCueDefinition,
  StopEffectLogicNode,
} from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import { CueType } from '../../../../../photonics-dmx/cues/types/cueTypes'
import type { EditorNode } from '../lib/types'
import { useStopEffectWarnings } from './useStopEffectWarnings'

const editorNode = (payload: EffectRaiserNode | StopEffectLogicNode): EditorNode => ({
  id: payload.id,
  position: { x: 0, y: 0 },
  data: { kind: payload.type, payload, label: payload.id },
})

const burst = editorNode({ id: 'burst-1', type: 'effect-raiser', effectId: 'burst' })
const stop = editorNode({
  id: 'stop-1',
  type: 'logic',
  logicType: 'stop-effect',
  raiserId: 'burst-1',
})

const cue: NetNodeCueDefinition = {
  id: 'c',
  name: 'Star Power',
  kind: 'lighting',
  cueType: CueType.StarPower,
  style: 'primary',
  nodes: { events: [], actions: [] },
  connections: [],
}

describe('useStopEffectWarnings', () => {
  it('marks a Stop Effect node once the raiser it names is deleted', () => {
    const { result, rerender } = renderHook(({ nodes }) => useStopEffectWarnings(nodes, cue), {
      initialProps: { nodes: [burst, stop] },
    })
    expect(result.current.warningNodeIds.size).toBe(0)

    rerender({ nodes: [stop] })

    expect([...result.current.warningNodeIds]).toEqual(['stop-1'])
    expect(result.current.warningMessages).toEqual([
      "cue 'Star Power': stop-effect 'stop-1' raiserId 'burst-1' is not an effect raiser here, so this stops nothing.",
    ])
  })

  it('marks nothing outside a cue', () => {
    const { result } = renderHook(() => useStopEffectWarnings([stop], null))

    expect(result.current.warningNodeIds.size).toBe(0)
  })
})
