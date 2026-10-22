import { describe, expect, it } from '@jest/globals'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { LightingNodeCue } from '../../../../cues/node/runtime/LightingNodeCue'
import { CueStyle } from '../../../../cues/interfaces/INetCue'
import { CueType } from '../../../../cues/types/cueTypes'
import type {
  ActionNode,
  NetEventNode,
  NetNodeCueDefinition,
  ValueSource,
} from '../../../../cues/types/nodeCueTypes'

const lit = (value: string | number): ValueSource => ({ source: 'literal', value })

const white: ActionNode = {
  id: 'white',
  type: 'action',
  effectType: 'set-color',
  target: { groups: lit('front'), filter: lit('all') },
  color: { name: lit('white'), brightness: lit('max'), blendMode: lit('replace') },
  timing: {
    waitForCondition: lit('none'),
    waitForTime: lit(0),
    duration: lit(0),
    waitUntilCondition: lit('none'),
    waitUntilTime: lit(0),
  },
  layer: lit(10),
}

function cue(cueType: CueType, style: 'primary' | 'secondary'): LightingNodeCue {
  const started: NetEventNode = { id: 'started', type: 'event', eventType: 'cue-started' }
  const definition: NetNodeCueDefinition = {
    id: `cue-${cueType}`,
    name: cueType,
    kind: 'lighting',
    cueType,
    style,
    nodes: { events: [started], actions: [white] },
    connections: [{ from: started.id, to: white.id }],
    layout: { nodePositions: {} },
  }
  return new LightingNodeCue('g', NodeCueCompiler.compileCue(definition, 'yarg'))
}

describe('LightingNodeCue style', () => {
  it.each([
    CueType.Strobe_Slow,
    CueType.Strobe_Medium,
    CueType.Strobe_Fast,
    CueType.Strobe_Fastest,
  ])('runs %s saved as primary over the look', (cueType) => {
    expect(cue(cueType, 'primary').style).toBe(CueStyle.Secondary)
  })

  it('runs a look as the style its file names', () => {
    expect(cue(CueType.Chorus, 'primary').style).toBe(CueStyle.Primary)
    expect(cue(CueType.Chorus, 'secondary').style).toBe(CueStyle.Secondary)
  })
})
