import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { LightingNodeCue } from '../../../../cues/node/runtime/LightingNodeCue'
import { EffectRegistry } from '../../../../cues/node/runtime/EffectRegistry'
import { CueType, type CueData } from '../../../../cues/types/cueTypes'
import type { ActionNode, NetNodeCueDefinition } from '../../../../cues/types/nodeCueTypes'
import { RENDERER_RECEIVE } from '../../../../../shared/ipcChannels'
import { createSequencerHarness, type SequencerHarness } from '../../../helpers/sequencerHarness'

function paint(
  id: string,
  group: 'front' | 'back',
  color: string,
  waitUntil: 'keyframe' | 'none',
): ActionNode {
  return {
    id,
    type: 'action',
    effectType: 'set-color',
    target: {
      groups: { source: 'literal', value: group },
      filter: { source: 'literal', value: 'all' },
    },
    color: {
      name: { source: 'literal', value: color },
      brightness: { source: 'literal', value: 'high' },
    },
    timing: {
      waitForCondition: { source: 'literal', value: 'none' },
      waitForTime: { source: 'literal', value: 0 },
      duration: { source: 'literal', value: 100 },
      waitUntilCondition: { source: 'literal', value: waitUntil },
      waitUntilTime: { source: 'literal', value: 0 },
    },
    layer: { source: 'literal', value: 1 },
  }
}

/** Every beat reaches one keyframe-held red, then paints the back lights green. */
const beatsShareOneHold: NetNodeCueDefinition = {
  id: 'shared',
  name: 'Beats share one hold',
  kind: 'lighting',
  cueType: CueType.Default,
  style: 'secondary',
  variables: [],
  nodes: {
    events: [{ id: 'beat', type: 'event', eventType: 'beat' }],
    actions: [paint('hold', 'front', 'red', 'keyframe'), paint('mark', 'back', 'green', 'none')],
    logic: [],
  },
  connections: [
    { from: 'beat', to: 'hold' },
    { from: 'hold', to: 'mark' },
  ],
}

describe('runs parked on a held effect', () => {
  let h: SequencerHarness | null = null
  let cue: LightingNodeCue | null = null

  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['queueMicrotask', 'Date', 'performance', 'nextTick', 'setImmediate'],
    })
  })

  afterEach(() => {
    cue?.onStopEveryRig()
    h?.cleanup()
    cue = null
    h = null
    jest.useRealTimers()
  })

  it('each go on once when the keyframe releases the hold', () => {
    const marks: string[] = []
    h = createSequencerHarness({ frontCount: 4, backCount: 4 })
    cue = new LightingNodeCue(
      'g',
      NodeCueCompiler.compileCue(beatsShareOneHold, 'yarg'),
      new EffectRegistry(),
      {
        emit: (channel: string, payload: unknown) => {
          const event = payload as { type?: string; nodeId?: string }
          if (
            channel === RENDERER_RECEIVE.NODE_EXECUTION &&
            event.type === 'activated' &&
            event.nodeId === 'mark'
          ) {
            marks.push(event.nodeId)
          }
        },
      },
    )

    const beats = 40
    for (let i = 0; i < beats; i++) {
      cue.execute(
        { beat: 'Strong', strobeState: 'Strobe_Off' } as CueData,
        h.sequencer,
        h.lightManager,
      )
      h.advanceBy(250)
    }
    expect(marks).toHaveLength(0)

    h.sequencer.onKeyframe()
    h.advanceBy(200)
    expect(marks).toHaveLength(beats)
    expect(h.getLightState(h.backLightIds[0])?.green).toBe(255)

    h.sequencer.onKeyframe()
    h.advanceBy(200)
    expect(marks).toHaveLength(beats)
  })
})
