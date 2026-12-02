import { describe, expect, it } from '@jest/globals'
import {
  FORMAT_STEPS,
  bringForward,
  newerFormatRefusal,
} from '../../../../cues/node/loader/fileFormatVersions'
import { NODE_FILE_VERSION } from '../../../../cues/types/nodeCueTypes'

const CUES = { kind: 'cues' } as const

const lit = (value: unknown) => ({ source: 'literal', value })

/**
 * A cue file holding each value the version 1 rules read differently from the version 2 rules, with
 * a Wait For delay counted `count` times.
 */
const versionOneFile = (fields: object = {}, count: object = lit(3)) => ({
  version: 1,
  mode: 'yarg',
  group: {
    id: 'my-cues',
    name: 'My cues',
    variables: [{ name: 'off', type: 'color', scope: 'cue-group', initialValue: 'transparent' }],
  },
  cues: [
    {
      id: 'c1',
      name: 'Intro',
      kind: 'lighting',
      nodes: {
        actions: [
          {
            id: 'a1',
            color: { name: lit('transparent'), opacity: lit(1) },
            timing: {
              waitForCondition: lit('delay'),
              waitForTime: lit(100),
              waitForConditionCount: count,
            },
          },
        ],
      },
    },
  ],
  ...fields,
})

describe('file format steps', () => {
  it('run from version 1 to the version below the one this build writes with no gap', () => {
    expect(FORMAT_STEPS.map((step) => step.from)).toEqual(
      Array.from({ length: NODE_FILE_VERSION - 1 }, (_, index) => index + 1),
    )
  })
})

describe('bringForward', () => {
  it('reads a version 1 user file on the older rules and sets it to version 2', () => {
    const file = versionOneFile()

    const result = bringForward(file, CUES)

    expect(result).toEqual({
      notes: [
        "Transparent above opacity 0 in 'Intro' now reads black at that opacity, as it did in older versions.",
        "Transparent through a variable, a colour list or an effect parameter in 'My cues' now reads black, as it did in older versions.",
      ],
      versionRaised: true,
    })
    expect(file.version).toBe(NODE_FILE_VERSION)
    expect(file.group.variables[0]!.initialValue).toBe('black')
    const [action] = file.cues[0]!.nodes.actions
    expect(action!.color.name).toEqual(lit('black'))
  })

  it.each([
    ['a literal count', lit(3)],
    ['a count a variable holds', { source: 'variable', name: 'repeats' }],
  ])('keeps %s on a Wait For delay in a version 1 user file', (_name, count) => {
    const file = versionOneFile({}, count)
    const [action] = file.cues[0]!.nodes.actions
    const timingBefore = structuredClone(action!.timing)

    bringForward(file, CUES)

    expect(action!.timing).toEqual(timingBefore)
  })

  it('reads a library v0.7.0-alpha.7 shipped on the older rules and sets it to version 2', () => {
    const file = versionOneFile({ bundled: true, cueVersion: 10 })
    file.group.id = 'yarg-stagekit'

    const result = bringForward(file, CUES)

    expect(result.notes).toHaveLength(2)
    expect(result.versionRaised).toBe(true)
  })

  it('sets a current-rules version 1 shipped file to version 2 without rewriting it', () => {
    const file = versionOneFile({ bundled: true, cueVersion: 11 })
    file.group.id = 'yarg-stagekit'
    const before = structuredClone(file)

    expect(bringForward(file, CUES)).toEqual({ notes: [], versionRaised: true })
    expect(file).toEqual({ ...before, version: NODE_FILE_VERSION })
  })

  it('sets a marked version 1 file under a group id alpha.7 did not ship to version 2', () => {
    const file = versionOneFile({ bundled: true })
    const before = structuredClone(file)

    expect(bringForward(file, { kind: 'effects' })).toEqual({ notes: [], versionRaised: true })
    expect(file).toEqual({ ...before, version: NODE_FILE_VERSION })
  })

  it.each([
    ['a file at the version this build writes', NODE_FILE_VERSION],
    ['a file of a newer version', NODE_FILE_VERSION + 1],
    ['a file of version 0', 0],
    ['a file of a fractional version', 1.5],
    ['a file with a version string', '1'],
    ['a file with no version', undefined],
  ])('leaves %s as it is', (_name, version) => {
    const file = versionOneFile({ version })
    const before = structuredClone(file)

    expect(bringForward(file, CUES)).toEqual({ notes: [], versionRaised: false })
    expect(file).toEqual(before)
  })
})

describe('bringForward on transparent held as text', () => {
  const read = (name: string) => ({ source: 'variable', name })
  const text = (name: string) => ({
    name,
    type: 'string',
    scope: 'cue',
    initialValue: 'transparent',
  })
  const write = (varName: string, value: object) => ({ varName, valueType: 'string', value })

  /**
   * A version 1 user file holding transparent as a colour and as text: `mode` is only compared as
   * text, `shade` names Intro's colour, `relay` is copied into `shade`, and a raiser passes
   * `raised` on to an effect.
   */
  const textAndColourFile = (raised: Record<string, object> = {}) => ({
    version: 1,
    mode: 'yarg',
    group: {
      id: 'my-cues',
      name: 'My cues',
      variables: [{ name: 'off', type: 'color', scope: 'cue-group', initialValue: 'transparent' }],
    },
    cues: [
      {
        id: 'c1',
        name: 'Intro',
        kind: 'lighting',
        variables: [text('mode'), text('shade'), text('relay'), text('passed')],
        nodes: {
          actions: [{ id: 'a1', color: { name: read('shade'), opacity: lit(1) } }],
          logic: [
            {
              id: 'l1',
              logicType: 'conditional',
              comparator: '==',
              left: read('mode'),
              right: lit('transparent'),
            },
            {
              id: 'l2',
              logicType: 'variable',
              mode: 'set',
              ...write('mode', lit('transparent')),
              assignments: [write('mode', lit('transparent')), write('shade', lit('transparent'))],
            },
            { id: 'l3', logicType: 'variable', mode: 'set', ...write('shade', read('relay')) },
            {
              id: 'l4',
              logicType: 'random',
              mode: 'random-choice',
              choices: ['red', 'transparent'],
              assignTo: 'mode',
              rolls: [{ mode: 'random-choice', choices: ['transparent'], assignTo: 'shade' }],
            },
          ],
          effectRaisers: [{ id: 'r1', effectId: 'e', parameterValues: raised }],
        },
      },
    ],
  })

  it('reads it as black only where a colour slot reads it', () => {
    const file = textAndColourFile()

    expect(bringForward(file, CUES).notes).toEqual([
      "Transparent through a variable, a colour list or an effect parameter in 'My cues', 'Intro' now reads black, as it did in older versions.",
    ])
    expect(file.group.variables[0]!.initialValue).toBe('black')
    const [cue] = file.cues
    expect(cue!.variables.map((v) => [v.name, v.initialValue])).toEqual([
      ['mode', 'transparent'],
      ['shade', 'black'],
      ['relay', 'black'],
      ['passed', 'transparent'],
    ])
    expect(cue!.nodes.logic).toMatchObject([
      { right: lit('transparent') },
      {
        value: lit('transparent'),
        assignments: [{ value: lit('transparent') }, { value: lit('black') }],
      },
      { value: read('relay') },
      { choices: ['red', 'transparent'], rolls: [{ choices: ['black'] }] },
    ])
  })

  it('leaves transparent text no colour slot reads as it is and sets the file to version 2', () => {
    const file = textAndColourFile()
    file.group.variables = []
    file.cues[0]!.nodes.actions = []
    const before = structuredClone(file)

    expect(bringForward(file, CUES)).toEqual({ notes: [], versionRaised: true })
    expect(file).toEqual({ ...before, version: NODE_FILE_VERSION })
  })

  it('reads what a raiser passes as a colour, since the effect that reads it sits in another file', () => {
    const file = textAndColourFile({ lowColor: lit('transparent'), tint: read('passed') })

    bringForward(file, CUES)

    const [cue] = file.cues
    expect(cue!.variables[3]!.initialValue).toBe('black')
    expect(cue!.nodes.effectRaisers[0]!.parameterValues).toEqual({
      lowColor: lit('black'),
      tint: read('passed'),
    })
  })

  it('reads a variable another cue shares as black where any cue of the file draws it', () => {
    const shared = (name: string, scope: string) => ({ ...text(name), scope })
    const drawing = (id: string, name: string) => ({
      id,
      color: { name: read(name), opacity: lit(1) },
    })
    const file = {
      version: 1,
      mode: 'yarg',
      group: { id: 'my-cues', name: 'My cues', variables: [] },
      cues: [
        {
          id: 'c1',
          name: 'Intro',
          kind: 'lighting',
          variables: [
            shared('shade', 'cue-group'),
            shared('tone', 'cue-group'),
            shared('stomp', 'cross-group'),
            text('own'),
          ],
          nodes: {
            logic: [
              {
                id: 'l1',
                logicType: 'variable',
                mode: 'set',
                ...write('shade', lit('transparent')),
              },
            ],
          },
        },
        {
          id: 'c2',
          name: 'Verse',
          kind: 'lighting',
          variables: [shared('tone', 'cue-group')],
          nodes: {
            actions: [
              drawing('a1', 'shade'),
              drawing('a2', 'tone'),
              drawing('a3', 'stomp'),
              drawing('a4', 'own'),
            ],
          },
        },
      ],
    }

    bringForward(file, CUES)

    const [intro] = file.cues
    expect(intro!.variables.map((v) => [v.name, v.initialValue])).toEqual([
      ['shade', 'black'],
      ['tone', 'black'],
      ['stomp', 'black'],
      ['own', 'transparent'],
    ])
    expect(intro!.nodes.logic![0]!.value).toEqual(lit('black'))
  })

  it('reads an effect parameter as black only when the effect draws it as a colour', () => {
    const file = {
      version: 1,
      effects: [
        {
          id: 'e1',
          name: 'Sweep Colour',
          variables: [
            { ...text('lowColor'), isParameter: true },
            { ...text('label'), isParameter: true },
          ],
          nodes: { actions: [{ id: 'a1', color: { name: read('lowColor'), opacity: lit(1) } }] },
        },
      ],
    }

    bringForward(file, { kind: 'effects' })

    expect(file.effects[0]!.variables.map((v) => v.initialValue)).toEqual(['black', 'transparent'])
  })
})

describe('newerFormatRefusal', () => {
  it('refuses a file of a newer version, naming both versions', () => {
    expect(newerFormatRefusal({ version: NODE_FILE_VERSION + 1 })).toBe(
      `Written by a newer Photonics (file format ${NODE_FILE_VERSION + 1}, this build reads up to ${NODE_FILE_VERSION}). Update Photonics to use it.`,
    )
  })

  it.each([
    ['version 1', { version: 1 }],
    ['the version this build writes', { version: NODE_FILE_VERSION }],
    ['a fractional version', { version: NODE_FILE_VERSION + 0.5 }],
    ['no version', {}],
    ['an array', [{ version: NODE_FILE_VERSION + 1 }]],
    ['null', null],
  ])('leaves a file with %s to validation', (_name, file) => {
    expect(newerFormatRefusal(file)).toBeNull()
  })
})
