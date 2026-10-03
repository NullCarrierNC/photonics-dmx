import { describe, expect, it } from '@jest/globals'
import { buildNetGroup } from '../../../../cues/node/loader/cueGroupBuilders'
import { EffectCompiler } from '../../../../cues/node/compiler/EffectCompiler'
import { EffectRegistry } from '../../../../cues/node/runtime/EffectRegistry'
import type {
  NetNodeCueFile,
  ValueSource,
  YargEffectDefinition,
} from '../../../../cues/types/nodeCueTypes'
import { CueType } from '../../../../cues/types/cueTypes'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'

const lit = (value: string | number): ValueSource => ({ source: 'literal', value })

/** An effect painting the front in the colour its one parameter, `parameter`, names. */
const colourEffect = (parameter: string): YargEffectDefinition => ({
  id: 'fx',
  name: 'Colour effect',
  mode: 'yarg',
  variables: [
    { name: parameter, type: 'string', scope: 'cue', initialValue: 'red', isParameter: true },
  ],
  connections: [{ from: 'L', to: 'A' }],
  nodes: {
    events: [],
    actions: [
      {
        id: 'A',
        type: 'action',
        effectType: 'set-color',
        target: { groups: lit('front'), filter: lit('all') },
        color: { name: { source: 'variable', name: parameter }, brightness: lit('high') },
        timing: {
          waitForCondition: lit('none'),
          waitForTime: lit(0),
          duration: lit(0),
          waitUntilCondition: lit('none'),
          waitUntilTime: lit(0),
        },
      },
    ],
    effectListeners: [{ id: 'L', type: 'effect-listener' }],
  },
})

const raisingFile = (parameterValues: Record<string, ValueSource>): NetNodeCueFile => ({
  version: 1,
  mode: 'yarg',
  group: { id: 'g', name: 'Group' },
  cues: [
    {
      id: 'c',
      name: 'Cue',
      kind: 'lighting',
      cueType: CueType.Default,
      style: 'primary',
      nodes: {
        events: [{ id: 'E', type: 'event', eventType: 'cue-started' }],
        actions: [],
        effectRaisers: [
          { id: 'R', type: 'effect-raiser', label: 'Paint', effectId: 'fx', parameterValues },
        ],
      },
      connections: [{ from: 'E', to: 'R' }],
    },
  ],
})

async function loadWarnings(
  parameter: string,
  parameterValues: Record<string, ValueSource>,
): Promise<{ errors: string[]; warnings: string[] }> {
  const effects = new EffectRegistry()
  effects.registerEffect('fx', EffectCompiler.compile(colourEffect(parameter)))
  const errors: string[] = []
  const warnings: string[] = []
  await buildNetGroup(
    raisingFile(parameterValues),
    errors,
    { runtimeBroadcaster: noopRuntimeBroadcaster(), buildEffectRegistry: async () => effects },
    warnings,
  )
  return { errors, warnings }
}

describe('effect raiser parameters at load', () => {
  it.each(['constructor', 'valueOf', 'toString'])(
    "reads nothing for a parameter named '%s' the raiser leaves unset",
    async (parameter) => {
      expect(await loadWarnings(parameter, {})).toEqual({ errors: [], warnings: [] })
    },
  )

  it('checks a value the raiser passes for a parameter named like an inherited member', async () => {
    const { warnings } = await loadWarnings('constructor', { constructor: lit('mauve') })
    expect(warnings).toHaveLength(1)
  })

  it('warns for a parameter the effect does not declare', async () => {
    expect(await loadWarnings('color', { colr: lit('blue') })).toEqual({
      errors: [],
      warnings: [
        "cue 'Default': effect raiser 'Paint' passes 'colr', which effect 'Colour effect' does not declare, so the effect never reads it.",
      ],
    })
  })
})
