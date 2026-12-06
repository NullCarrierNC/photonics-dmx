import { describe, expect, it } from '@jest/globals'
import { migrateOlderNodeFile } from '../../../../cues/node/loader/migrateOlderNodeFile'
import { NODE_FILE_VERSION } from '../../../../cues/types/nodeCueTypes'

const CUES = { kind: 'cues' } as const

const variable = (name: string, scope = 'cue') => ({
  name,
  type: 'number',
  scope,
  initialValue: 0,
})

const read = (name: string) => ({ source: 'variable', name })

describe('migrateOlderNodeFile', () => {
  it('renames each non-conforming variable and every use of it in the file', () => {
    const file = {
      group: { id: 'g', name: 'G', variables: [variable('my var', 'cue-group')] },
      cues: [
        {
          id: 'c1',
          name: 'One',
          kind: 'lighting',
          variables: [variable('beat-count'), variable('beat_count'), variable('2x')],
          nodes: {
            events: [],
            actions: [{ id: 'a1', timing: { duration: read('beat-count') } }],
            logic: [
              { id: 'l1', logicType: 'variable', varName: '2x', value: read('my var') },
              {
                id: 'l2',
                logicType: 'variable',
                assignments: [{ varName: 'beat-count', value: read('2x') }],
              },
              { id: 'l3', logicType: 'random', rolls: [{ assignTo: 'my var' }] },
              { id: 'l4', logicType: 'concat-lights', sourceVariables: ['2x', 'other'] },
              { id: 'l5', logicType: 'debugger', variablesToLog: ['beat-count'] },
              { id: 'l6', logicType: 'frame-gate', assignOpenMs: '2x' },
            ],
          },
        },
      ],
    }

    const changes = migrateOlderNodeFile(file, CUES)

    expect(file.group.variables[0].name).toBe('my_var')
    expect(file.cues[0].variables.map((v) => v.name)).toEqual(['beat_count_2', 'beat_count', '_2x'])
    expect(file.cues[0].nodes).toEqual({
      events: [],
      actions: [{ id: 'a1', timing: { duration: read('beat_count_2') } }],
      logic: [
        { id: 'l1', logicType: 'variable', varName: '_2x', value: read('my_var') },
        {
          id: 'l2',
          logicType: 'variable',
          assignments: [{ varName: 'beat_count_2', value: read('_2x') }],
        },
        { id: 'l3', logicType: 'random', rolls: [{ assignTo: 'my_var' }] },
        { id: 'l4', logicType: 'concat-lights', sourceVariables: ['_2x', 'other'] },
        { id: 'l5', logicType: 'debugger', variablesToLog: ['beat_count_2'] },
        { id: 'l6', logicType: 'frame-gate', assignOpenMs: '_2x' },
      ],
    })
    expect(changes).toEqual({
      older: [expect.stringContaining("'beat-count' is now 'beat_count_2'")],
      unknown: [],
      versionRaised: false,
    })
  })

  it('renames a variable named like an expression built-in and leaves expression text as it is', () => {
    const file = {
      group: { id: 'g', name: 'G' },
      cues: [
        {
          id: 'c1',
          name: 'One',
          kind: 'lighting',
          variables: ['min', 'pi', 'pi_2', 'a', 'b'].map((name) => variable(name)),
          nodes: {
            events: [],
            actions: [{ id: 'a1', timing: { duration: read('pi') } }],
            logic: [
              { id: 'l1', logicType: 'expression', expression: 'min(a, b) + pi', assignTo: 'min' },
            ],
          },
        },
      ],
    }

    const changes = migrateOlderNodeFile(file, CUES)

    expect(file.cues[0].variables.map((v) => v.name)).toEqual(['min_2', 'pi_3', 'pi_2', 'a', 'b'])
    expect(file.cues[0].nodes.actions[0].timing.duration).toEqual(read('pi_3'))
    expect(file.cues[0].nodes.logic).toEqual([
      { id: 'l1', logicType: 'expression', expression: 'min(a, b) + pi', assignTo: 'min_2' },
    ])
    expect(changes.older).toEqual([
      "Variable names cannot be built-in expression names: 'min' is now 'min_2', 'pi' is now 'pi_3'.",
    ])
  })

  it('renames a bare use of a variable named like a built-in function in expression text', () => {
    const expression = (id: string, text: string) => ({
      id,
      logicType: 'expression',
      expression: text,
      assignTo: 'a',
    })
    const file = {
      group: { id: 'g', name: 'G' },
      cues: [
        {
          id: 'c1',
          name: 'One',
          kind: 'lighting',
          variables: ['min', 'pi', 'a', 'b'].map((name) => variable(name)),
          nodes: {
            events: [],
            actions: [],
            logic: [
              expression('l1', 'min(a,b)*2.50+  min /pi'),
              expression('l2', 'max(min, 1)'),
              expression('l3', 'min (a) + pi'),
            ],
          },
        },
      ],
    }

    migrateOlderNodeFile(file, CUES)

    expect(file.cues[0].nodes.logic.map((node) => node.expression)).toEqual([
      'min(a,b)*2.50+  min_2 /pi',
      'max(min_2, 1)',
      'min (a) + pi',
    ])
  })

  it('renames an effect raiser parameter the effect file renames', () => {
    const file = {
      group: { id: 'g', name: 'G' },
      cues: [
        {
          id: 'c1',
          name: 'One',
          nodes: {
            events: [],
            actions: [],
            effectRaisers: [
              {
                id: 'r1',
                type: 'effect-raiser',
                effectId: 'fx',
                parameterValues: { 'beat-count': { source: 'literal', value: 4 } },
              },
            ],
          },
        },
      ],
    }

    migrateOlderNodeFile(file, CUES)

    expect(file.cues[0].nodes.effectRaisers[0].parameterValues).toEqual({
      beat_count: { source: 'literal', value: 4 },
    })
  })

  it('reports a raiser key and a variable of one name that take different names', () => {
    const file = {
      group: { id: 'g', name: 'G' },
      cues: [
        {
          id: 'c1',
          name: 'One',
          kind: 'lighting',
          variables: [variable('beat-count')],
          effects: [{ effectFileId: 'fx', effectId: 'counter', name: 'Counter' }],
          nodes: {
            events: [],
            actions: [],
            effectRaisers: [
              {
                id: 'r1',
                type: 'effect-raiser',
                effectId: 'counter',
                parameterValues: { 'beat-count': read('beat-count') },
              },
            ],
          },
        },
      ],
    }

    const changes = migrateOlderNodeFile(file, {
      kind: 'cues',
      effectFileRenames: () => new Map([['beat-count', 'beat_count_2']]),
    })

    expect(file.cues[0].nodes.effectRaisers[0].parameterValues).toEqual({
      beat_count_2: read('beat_count'),
    })
    expect(changes.older).toEqual([
      "Variable names must use letters, digits and underscores: 'beat-count' is now 'beat_count', 'beat-count' is now 'beat_count_2'.",
    ])
  })

  it('renames a raiser key as its own file renames the effect it raises', () => {
    const file = {
      group: { id: 'fx', name: 'FX' },
      effects: [
        {
          id: 'counter',
          name: 'Counter',
          variables: [
            { name: 'beat_count', type: 'number', initialValue: 1, isParameter: true },
            { name: 'beat-count', type: 'number', initialValue: 2, isParameter: true },
          ],
          nodes: {},
        },
        {
          id: 'outer',
          name: 'Outer',
          nodes: {
            effectRaisers: [
              {
                id: 'r1',
                type: 'effect-raiser',
                effectId: 'counter',
                parameterValues: { 'beat-count': { source: 'literal', value: 4 } },
              },
            ],
          },
        },
      ],
    }

    migrateOlderNodeFile(file, CUES)

    expect(file.effects[0].variables?.map((v) => v.name)).toEqual(['beat_count', 'beat_count_2'])
    expect(file.effects[1].nodes.effectRaisers?.[0].parameterValues).toEqual({
      beat_count_2: { source: 'literal', value: 4 },
    })
  })

  it('reads an unknown easing as the default, in a value source or a bare string', () => {
    const file = {
      effects: [
        {
          id: 'e1',
          name: 'Swell',
          nodes: {
            actions: [
              { id: 'a1', timing: { easing: { source: 'literal', value: 'sin-out' } } },
              { id: 'a2', timing: { easing: 'sin-out' } },
              { id: 'a3', timing: { easing: { source: 'literal', value: 'springOut' } } },
              { id: 'a4', timing: { easing: 'bounce' } },
              { id: 'a5', timing: { easing: { source: 'literal', value: 'cubicIn' } } },
              { id: 'a6', timing: { easing: { source: 'variable', name: 'curve' } } },
            ],
          },
        },
      ],
    }

    const changes = migrateOlderNodeFile(file, CUES)

    expect(file.effects[0].nodes.actions.map((a) => a.timing.easing)).toEqual([
      { source: 'literal', value: 'sinInOut' },
      'sinInOut',
      { source: 'literal', value: 'sinInOut' },
      'sinInOut',
      { source: 'literal', value: 'cubicIn' },
      { source: 'variable', name: 'curve' },
    ])
    expect(changes).toEqual({
      older: ["Unknown easing 'sin-out' in 'Swell' now reads sinInOut."],
      unknown: [
        "Easing 'springOut', 'bounce' in 'Swell' is not one this version knows and plays as sinInOut.",
      ],
      versionRaised: false,
    })
  })

  it('leaves colour initial values as they are and stores other values as they read', () => {
    const file = {
      group: {
        id: 'g',
        name: 'G',
        variables: [
          { name: 'accent', type: 'color', scope: 'cue-group', initialValue: 'mauve' },
          {
            name: 'palette',
            type: 'color-array',
            scope: 'cue-group',
            initialValue: ['red', 'Bleu'],
          },
          { name: 'steps', type: 'number', scope: 'cue-group', initialValue: '4' },
        ],
      },
      cues: [],
    }

    const changes = migrateOlderNodeFile(file, CUES)

    expect(file.group.variables.map((v) => v.initialValue)).toEqual(['mauve', ['red', 'Bleu'], 4])
    expect(changes).toEqual({
      older: [
        "Initial values their type cannot hold now hold what the cue reads: 'steps' is now 4.",
      ],
      unknown: [],
      versionRaised: false,
    })
  })

  it('leaves an action blend mode this version does not know as it is', () => {
    const lit = (value: unknown) => ({ source: 'literal', value })
    const file = {
      cues: [
        {
          id: 'c1',
          name: 'Glow',
          kind: 'lighting',
          nodes: {
            actions: [
              { id: 'a1', color: { name: lit('red'), blendMode: lit('screen') } },
              { id: 'a2', color: { name: lit('red'), blendMode: lit('overlay') } },
            ],
          },
        },
      ],
    }

    const changes = migrateOlderNodeFile(file, CUES)

    expect(file.cues[0].nodes.actions.map((a) => a.color)).toEqual([
      { name: lit('red'), blendMode: lit('screen') },
      { name: lit('red'), blendMode: lit('replace') },
    ])
    expect(changes).toEqual({
      older: ["Retired blend mode multiply or overlay in 'Glow' now reads replace."],
      unknown: [],
      versionRaised: false,
    })
  })

  it('draws an action layer above the top cue layer on the top cue layer', () => {
    const layer = (value: unknown) => ({ source: 'literal', value })
    const file = {
      group: { id: 'g', name: 'G' },
      effects: [
        {
          id: 'e1',
          name: 'Flash',
          nodes: {
            actions: [
              { id: 'a1', layer: layer(255) },
              { id: 'a2', layer: layer(300) },
              { id: 'a3', layer: layer(254) },
              { id: 'a4', layer: read('lyr') },
            ],
          },
        },
      ],
    }

    const changes = migrateOlderNodeFile(file, CUES)

    expect(file.effects[0].nodes.actions.map((action) => action.layer)).toEqual([
      layer(254),
      layer(254),
      layer(254),
      read('lyr'),
    ])
    expect(changes).toEqual({
      older: ["Layer 255, 300 in 'Flash' now reads 254, the top layer a cue draws on."],
      unknown: [],
      versionRaised: false,
    })
  })

  it('reads a cue stored with no kind as a lighting cue', () => {
    const file = {
      group: { id: 'g', name: 'G' },
      cues: [
        { id: 'c1', name: 'One', cueType: 'Intro', nodes: {} },
        { id: 'c2', name: 'Two', kind: 'motion', cueType: 'Sweep', nodes: {} },
        { id: 'c3', name: 'Three', kind: 'lighting', cueType: 'Verse', nodes: {} },
      ],
    }

    const changes = migrateOlderNodeFile(file, CUES)

    expect(file.cues.map((cue) => cue.kind)).toEqual(['lighting', 'motion', 'lighting'])
    expect(changes).toEqual({
      older: ['Cues stored with no kind now read as lighting cues.'],
      unknown: [],
      versionRaised: false,
    })
  })

  it('drops a wait count below one from a wait with no condition', () => {
    const lit = (value: unknown) => ({ source: 'literal', value })
    const file = {
      cues: [
        {
          id: 'c1',
          name: 'Stomp',
          kind: 'lighting',
          nodes: {
            actions: [
              {
                id: 'a1',
                timing: {
                  waitForCondition: lit('none'),
                  waitForConditionCount: lit(0),
                  waitUntilCondition: lit('none'),
                  waitUntilConditionCount: lit(0),
                },
              },
              {
                id: 'a2',
                timing: { waitUntilCondition: lit('beat'), waitUntilConditionCount: lit(0) },
              },
              {
                id: 'a3',
                timing: { waitUntilCondition: lit('none'), waitUntilConditionCount: lit(2) },
              },
            ],
          },
        },
      ],
    }

    const changes = migrateOlderNodeFile(file, CUES)

    expect(file.cues[0].nodes.actions.map((a) => a.timing)).toEqual([
      { waitForCondition: lit('none'), waitUntilCondition: lit('none') },
      { waitUntilCondition: lit('beat'), waitUntilConditionCount: lit(0) },
      { waitUntilCondition: lit('none'), waitUntilConditionCount: lit(2) },
    ])
    expect(changes).toEqual({
      older: ["A wait count below one on a wait with no condition in 'Stomp' is dropped."],
      unknown: [],
      versionRaised: false,
    })
  })

  it('refuses a file of a newer format version and leaves it as it is', () => {
    const file = {
      version: NODE_FILE_VERSION + 1,
      group: { id: 'g', name: 'G' },
      cues: [{ id: 'c1', name: 'One', nodes: {} }],
    }
    const before = structuredClone(file)

    expect(() => migrateOlderNodeFile(file, CUES)).toThrow(
      `Written by a newer Photonics (file format ${NODE_FILE_VERSION + 1}, this build reads up to ${NODE_FILE_VERSION}). Update Photonics to use it.`,
    )
    expect(file).toEqual(before)
  })

  it('changes nothing in a file already on the current rules', () => {
    const file = {
      group: { id: 'g', name: 'G', variables: [variable('speed', 'cue-group')] },
      effects: [
        {
          id: 'e1',
          name: 'E',
          variables: [variable('beat_count')],
          nodes: {
            actions: [{ id: 'a1', color: { blendMode: { source: 'literal', value: 'add' } } }],
          },
        },
      ],
    }
    const before = structuredClone(file)

    expect(migrateOlderNodeFile(file, CUES)).toEqual({
      older: [],
      unknown: [],
      versionRaised: false,
    })
    expect(file).toEqual(before)
  })
})

describe('migrateOlderNodeFile on transparent in a version 1 user file', () => {
  const lit = (value: unknown) => ({ source: 'literal', value })

  /** A file holding transparent as a value everywhere a colour value can sit outside an action. */
  const withTransparentValues = (fields: object = {}) => ({
    version: 1,
    ...fields,
    group: {
      id: 'g',
      name: 'G',
      variables: [{ name: 'off', type: 'color', scope: 'cue-group', initialValue: 'transparent' }],
    },
    cues: [
      {
        id: 'c1',
        name: 'Sweep',
        kind: 'lighting',
        variables: [
          {
            name: 'palette',
            type: 'color-array',
            scope: 'cue',
            initialValue: ['red', 'transparent'],
          },
        ],
        nodes: {
          actions: [],
          logic: [
            { id: 'l1', logicType: 'variable', varName: 'off', value: lit('transparent') },
            {
              id: 'l2',
              logicType: 'variable',
              varName: 'off',
              assignments: [{ varName: 'off', valueType: 'color', value: lit('transparent') }],
            },
            { id: 'l3', logicType: 'color-from-index', colors: lit(['blue', 'transparent']) },
            {
              id: 'l4',
              logicType: 'indexed-variable',
              mode: 'set',
              varName: 'slot',
              index: lit(0),
              valueType: 'color',
              value: lit('transparent'),
            },
            {
              id: 'l5',
              logicType: 'random',
              mode: 'random-choice',
              choices: ['red', 'transparent'],
              assignTo: 'off',
              rolls: [{ mode: 'random-choice', choices: ['transparent'], assignTo: 'off' }],
            },
          ],
          effectRaisers: [
            { id: 'r1', effectId: 'e', parameterValues: { lowColor: lit('transparent') } },
          ],
        },
      },
    ],
  })

  it('reads it as black through a variable, an indexed slot, a colour or choice list and an effect parameter', () => {
    const file = withTransparentValues()

    expect(migrateOlderNodeFile(file, CUES)).toEqual({
      older: [
        "Transparent through a variable, a colour list or an effect parameter in 'G', 'Sweep' now reads black, as it did in older versions.",
      ],
      unknown: [],
      versionRaised: true,
    })
    expect(file.version).toBe(2)
    expect(file.group.variables[0]!.initialValue).toBe('black')
    const [cue] = file.cues
    expect(cue!.variables[0]!.initialValue).toEqual(['red', 'black'])
    const [set, multiSet, fromIndex, slot, random] = cue!.nodes.logic
    expect(set!.value).toEqual(lit('black'))
    expect(multiSet!.assignments![0]!.value).toEqual(lit('black'))
    expect(fromIndex!.colors).toEqual(lit(['blue', 'black']))
    expect(slot!.value).toEqual(lit('black'))
    expect(random!.choices).toEqual(['red', 'black'])
    expect(random!.rolls![0]!.choices).toEqual(['black'])
    expect(cue!.nodes.effectRaisers[0]!.parameterValues.lowColor).toEqual(lit('black'))
  })

  /** The file, marked as the shipped library `groupId` at `cueVersion`. */
  const shippedAs = (groupId: string, cueVersion: number) => {
    const file = withTransparentValues({ bundled: true, mode: 'yarg', cueVersion })
    file.group.id = groupId
    return file
  }

  it('leaves the values in a version 2 file as they are', () => {
    const file = withTransparentValues({ version: 2 })
    const before = structuredClone(file)

    expect(migrateOlderNodeFile(file, CUES)).toEqual({
      older: [],
      unknown: [],
      versionRaised: false,
    })
    expect(file).toEqual(before)
  })

  it.each([
    ['a marked file under a group id v0.7.0-alpha.7 did not ship', shippedAs('g', 0)],
    ['a marked file above the cueVersion v0.7.0-alpha.7 shipped', shippedAs('yarg-stagekit', 11)],
  ])('sets %s to the current format version and leaves its values as they are', (_name, file) => {
    const before = structuredClone(file)

    expect(migrateOlderNodeFile(file, CUES)).toEqual({
      older: [],
      unknown: [],
      versionRaised: true,
    })
    expect(file).toEqual({ ...before, version: NODE_FILE_VERSION })
  })

  it('reads the values in a library v0.7.0-alpha.7 shipped as an older file', () => {
    const file = shippedAs('yarg-stagekit', 10)

    expect(migrateOlderNodeFile(file, CUES).older).not.toEqual([])
    expect(file.version).toBe(NODE_FILE_VERSION)
  })

  it('reads an action transparent at an opacity a variable holds as black', () => {
    const file = {
      version: 1,
      cues: [
        {
          id: 'c1',
          name: 'Intro',
          kind: 'lighting',
          nodes: {
            actions: [
              { id: 'a1', color: { name: lit('transparent'), opacity: read('fade') } },
              { id: 'a2', color: { name: lit('transparent'), opacity: lit(0) } },
            ],
          },
        },
      ],
    }

    expect(migrateOlderNodeFile(file, CUES).older).toEqual([
      "Transparent above opacity 0 in 'Intro' now reads black at that opacity, as it did in older versions.",
    ])
    const [atVariable, atZero] = file.cues[0]!.nodes.actions
    expect([atVariable!.color.name.value, atZero!.color.name.value]).toEqual([
      'black',
      'transparent',
    ])
  })
})
