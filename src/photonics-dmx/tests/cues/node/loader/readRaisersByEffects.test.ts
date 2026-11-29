import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from '@jest/globals'
import { migrateOlderNodeFile } from '../../../../cues/node/loader/migrateOlderNodeFile'
import {
  readRaisersByEffects,
  type EffectLookup,
} from '../../../../cues/node/loader/readRaisersByEffects'
import type { EffectFile } from '../../../../cues/types/nodeCueTypes'

const read = (name: string) => ({ source: 'variable', name })

describe('readRaisersByEffects', () => {
  const coreEffects: EffectFile = JSON.parse(
    fs.readFileSync(
      path.resolve(
        __dirname,
        '../../../../../../resources/defaults/node-data/effects/yarg/yarg-core-effects.json',
      ),
      'utf-8',
    ),
  )
  const effects: EffectLookup = (fileId, effectId) =>
    fileId === 'yarg-core-effects'
      ? coreEffects.effects.find((effect) => effect.id === effectId)
      : undefined
  const lightArray = (name: string, scope = 'cue') => ({
    name,
    type: 'light-array',
    scope,
    initialValue: [],
  })
  const configData = (id: string, dataProperty: string, assignTo: string) => ({
    id,
    type: 'logic',
    logicType: 'config-data',
    dataProperty,
    assignTo,
  })
  const raiser = (id: string, effectId: string, parameterValues: Record<string, unknown>) => ({
    id,
    type: 'effect-raiser',
    effectId,
    parameterValues,
  })
  const references = [
    { effectId: 'effect-alternating-pattern', effectFileId: 'yarg-core-effects' },
    { effectId: 'effect-rotation-cw', effectFileId: 'yarg-core-effects' },
  ]

  it('reads group names for a light array whose every write is a whole-group array', () => {
    const file = {
      group: { id: 'g', name: 'G', variables: [lightArray('backs', 'cue-group')] },
      cues: [
        {
          id: 'c1',
          name: 'One',
          kind: 'lighting',
          effects: references,
          variables: [lightArray('everyLight'), lightArray('mixed')],
          nodes: {
            events: [],
            actions: [],
            logic: [
              configData('l1', 'all-lights-array', 'everyLight'),
              configData('l2', 'front-lights-array', 'mixed'),
              {
                id: 'l3',
                logicType: 'shuffle-lights',
                sourceVariable: 'everyLight',
                assignTo: 'mixed',
              },
            ],
            effectRaisers: [
              raiser('r1', 'effect-alternating-pattern', {
                lights: read('everyLight'),
                lightFilter: read('everyLight'),
                patternBGroups: read('mixed'),
              }),
              raiser('r2', 'effect-rotation-cw', { lights: read('everyLight') }),
              raiser('r3', 'effect-alternating-pattern', { lights: read('backs') }),
            ],
          },
        },
        {
          id: 'c2',
          name: 'Two',
          kind: 'lighting',
          nodes: {
            events: [],
            actions: [],
            logic: [configData('l4', 'back-lights-array', 'backs')],
          },
        },
      ],
    }

    const notes = readRaisersByEffects(file, effects)

    const [r1, r2, r3] = file.cues[0].nodes.effectRaisers ?? []
    expect(r1.parameterValues).toEqual({
      lights: { source: 'literal', value: 'front,back' },
      lightFilter: read('everyLight'),
      patternBGroups: read('mixed'),
    })
    expect(r2.parameterValues).toEqual({ lights: read('everyLight') })
    expect(r3.parameterValues).toEqual({ lights: { source: 'literal', value: 'back' } })
    expect(notes).toEqual([
      "A light array passed where an effect takes group names reads as the names of its groups: 'One' raiser 'r1' lights reads 'front,back', 'One' raiser 'r3' lights reads 'back'.",
    ])
  })

  it('draws a raiser layer above the top cue layer on the top cue layer', () => {
    const lit = (value: unknown) => ({ source: 'literal', value })
    const file = {
      group: { id: 'g', name: 'G' },
      cues: [
        {
          id: 'c1',
          name: 'Strobe',
          kind: 'lighting',
          effects: [{ effectId: 'effect-flash-color', effectFileId: 'yarg-core-effects' }],
          nodes: {
            events: [],
            actions: [],
            logic: [],
            effectRaisers: [
              raiser('r1', 'effect-flash-color', { layer: lit(255), holdTime: lit(255) }),
              raiser('r2', 'effect-flash-color', { layer: lit(200) }),
            ],
          },
        },
      ],
    }

    const notes = readRaisersByEffects(file, effects)

    const [r1, r2] = file.cues[0].nodes.effectRaisers
    expect(r1.parameterValues).toEqual({ layer: lit(254), holdTime: lit(255) })
    expect(r2.parameterValues).toEqual({ layer: lit(200) })
    expect(notes).toEqual([
      "Layer 255 passed to an effect in 'Strobe' reads 254, the top layer a cue draws on.",
    ])
  })

  it('leaves a raiser whose effect this build cannot find', () => {
    const file = {
      group: { id: 'g', name: 'G' },
      cues: [
        {
          id: 'c1',
          name: 'One',
          kind: 'lighting',
          effects: [{ effectId: 'effect-alternating-pattern', effectFileId: 'my-effects' }],
          variables: [lightArray('everyLight')],
          nodes: {
            events: [],
            actions: [],
            logic: [configData('l1', 'all-lights-array', 'everyLight')],
            effectRaisers: [
              raiser('r1', 'effect-alternating-pattern', { lights: read('everyLight') }),
            ],
          },
        },
      ],
    }
    const before = structuredClone(file)

    expect(readRaisersByEffects(file, effects)).toEqual([])
    expect(file).toEqual(before)
  })

  it('reads values migrateOlderNodeFile leaves as the file holds them', () => {
    const file = {
      group: { id: 'g', name: 'G' },
      cues: [
        {
          id: 'c1',
          name: 'Strobe',
          kind: 'lighting',
          effects: [{ effectId: 'effect-alternating-pattern', effectFileId: 'yarg-core-effects' }],
          variables: [lightArray('everyLight')],
          nodes: {
            events: [],
            actions: [],
            logic: [configData('l1', 'all-lights-array', 'everyLight')],
            effectRaisers: [
              raiser('r1', 'effect-alternating-pattern', {
                lights: read('everyLight'),
                layer: { source: 'literal', value: 255 },
              }),
            ],
          },
        },
      ],
    }
    const before = structuredClone(file)

    expect(migrateOlderNodeFile(file, { kind: 'cues' })).toEqual({
      older: [],
      unknown: [],
      versionRaised: false,
    })
    expect(file).toEqual(before)
    expect(readRaisersByEffects(file, effects)).toHaveLength(2)
  })
})
