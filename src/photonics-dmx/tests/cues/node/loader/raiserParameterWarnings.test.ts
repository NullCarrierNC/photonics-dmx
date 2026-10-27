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

/** An effect drawing a red front on the layer its one parameter, `paramLayer`, names. */
const layerEffect = (): YargEffectDefinition => {
  const effect = colourEffect('paramLayer')
  effect.variables = [
    { name: 'paramLayer', type: 'number', scope: 'cue', initialValue: 0, isParameter: true },
  ]
  effect.nodes.actions = (effect.nodes.actions ?? []).map((action) => ({
    ...action,
    color: { name: lit('red'), brightness: lit('high') },
    layer: { source: 'variable', name: 'paramLayer' },
  }))
  return effect
}

const raisingFile = (
  parameterValues: Record<string, ValueSource>,
  cueType = CueType.Default,
): NetNodeCueFile => ({
  version: 1,
  mode: 'yarg',
  group: { id: 'g', name: 'Group' },
  cues: [
    {
      id: 'c',
      name: 'Cue',
      kind: 'lighting',
      cueType,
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
  { effect = colourEffect(parameter), cueType = CueType.Default } = {},
): Promise<{ errors: string[]; warnings: string[] }> {
  const effects = new EffectRegistry()
  effects.registerEffect('fx', EffectCompiler.compile(effect))
  const errors: string[] = []
  const warnings: string[] = []
  await buildNetGroup(
    raisingFile(parameterValues, cueType),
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

  describe('passing a layer', () => {
    const passLayer = (layer: number, cueType: CueType) =>
      loadWarnings('paramLayer', { paramLayer: lit(layer) }, { effect: layerEffect(), cueType })

    it('warns when a look passes a star power layer', async () => {
      expect(await passLayer(241, CueType.Chorus)).toEqual({
        errors: [],
        warnings: [
          "cue 'Chorus': effect raiser 'Paint' parameter 'paramLayer': draws where layers 240 to 243 are kept for star power, one layer per player.",
        ],
      })
    })

    it.each([
      [CueType.Chorus, 100],
      [CueType.StarPower, 241],
    ])('says nothing when a %s cue passes layer %i', async (cueType, layer) => {
      expect(await passLayer(layer, cueType)).toEqual({ errors: [], warnings: [] })
    })
  })
})
