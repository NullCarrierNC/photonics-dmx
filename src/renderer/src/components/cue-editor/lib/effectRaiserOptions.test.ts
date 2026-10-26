import { describe, expect, it } from '@jest/globals'
import type { EditorNode, EditorNodeData } from './types'
import { effectRaiserOptions } from './effectRaiserOptions'

function node(
  id: string,
  kind: EditorNodeData['kind'],
  payload: object,
  extra: Partial<EditorNodeData> = {},
): EditorNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: { kind, label: '', payload: { id, ...payload } as EditorNodeData['payload'], ...extra },
  }
}

describe('effectRaiserOptions', () => {
  it('lists only the effect raisers, by id, with their label and effect', () => {
    const options = effectRaiserOptions([
      node('on', 'event', { eventType: 'cue-started' }),
      node(
        'burst-1',
        'effect-raiser',
        { effectId: 'burst' },
        {
          label: 'Raise Effect',
          effectName: 'Star Power Burst',
        },
      ),
      node('stop', 'logic', { logicType: 'stop-effect', raiserId: 'burst-1' }),
      node('breathe-1', 'effect-raiser', { effectId: 'breathe' }),
    ])

    expect(options).toEqual([
      { value: 'burst-1', label: 'Raise Effect (burst-1): Star Power Burst' },
      { value: 'breathe-1', label: 'breathe-1: breathe' },
    ])
  })
})
