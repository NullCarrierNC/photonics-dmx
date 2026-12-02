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
