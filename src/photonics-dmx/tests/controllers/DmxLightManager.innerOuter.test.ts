import { describe, expect, it } from '@jest/globals'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { ConfigStrobeType, FixtureTypes } from '../../types'
import type { DmxLight, LightingConfiguration, LightTarget } from '../../types'

function frontRow(position: number): DmxLight {
  const id = `l${position}`
  return {
    id,
    fixtureId: 'tpl-1',
    position,
    fixture: FixtureTypes.RGB,
    label: id,
    name: id,
    isStrobeEnabled: false,
    group: 'front',
    universe: 1,
    mount: 'floor',
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
  }
}

function managerWith(count: number): DmxLightManager {
  const frontLights = Array.from({ length: count }, (_, i) => frontRow(i + 1))
  const config: LightingConfiguration = {
    numLights: count,
    lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
    strobeType: ConfigStrobeType.None,
    frontLights,
    backLights: [],
    strobeLights: [],
  }
  return new DmxLightManager(config)
}

function positions(manager: DmxLightManager, target: LightTarget): number[] {
  return manager.getLights('front', target).map((light) => light.position)
}

const row = (count: number): number[] => Array.from({ length: count }, (_, i) => i + 1)

describe('DmxLightManager inner and outer half targets', () => {
  it.each([
    [3, [1, 3], [2]],
    [4, [1, 4], [2, 3]],
    [5, [1, 5], [2, 3, 4]],
    [7, [1, 2, 6, 7], [3, 4, 5]],
    [8, [1, 2, 7, 8], [3, 4, 5, 6]],
    [9, [1, 2, 8, 9], [3, 4, 5, 6, 7]],
    [11, [1, 2, 3, 9, 10, 11], [4, 5, 6, 7, 8]],
    [12, [1, 2, 3, 10, 11, 12], [4, 5, 6, 7, 8, 9]],
  ])('splits a %i-light row into outer %j and inner %j either way', (count, outer, inner) => {
    const manager = managerWith(count)

    expect(positions(manager, 'outter-half-major')).toEqual(outer)
    expect(positions(manager, 'inner-half-minor')).toEqual(inner)
    expect(positions(manager, 'outter-half-minor')).toEqual(outer)
    expect(positions(manager, 'inner-half-major')).toEqual(inner)
  })

  it.each([
    [6, [1, 2, 5, 6], [3, 4], [1, 6], [2, 3, 4, 5]],
    [10, [1, 2, 3, 8, 9, 10], [4, 5, 6, 7], [1, 2, 9, 10], [3, 4, 5, 6, 7, 8]],
    [
      14,
      [1, 2, 3, 4, 11, 12, 13, 14],
      [5, 6, 7, 8, 9, 10],
      [1, 2, 3, 12, 13, 14],
      [4, 5, 6, 7, 8, 9, 10, 11],
    ],
  ])(
    'gives the spare pair of a %i-light row to the major half',
    (count, outerMajor, innerMinor, outerMinor, innerMajor) => {
      const manager = managerWith(count)

      expect(positions(manager, 'outter-half-major')).toEqual(outerMajor)
      expect(positions(manager, 'inner-half-minor')).toEqual(innerMinor)
      expect(positions(manager, 'outter-half-minor')).toEqual(outerMinor)
      expect(positions(manager, 'inner-half-major')).toEqual(innerMajor)
    },
  )

  it.each([1, 2])('puts every light of a %i-light row in both halves', (count) => {
    const manager = managerWith(count)

    for (const target of [
      'outter-half-major',
      'outter-half-minor',
      'inner-half-major',
      'inner-half-minor',
    ] as const) {
      expect(positions(manager, target)).toEqual(row(count))
    }
  })

  it.each([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])(
    'puts each light of a %i-light row in one half of each pair, mirrored',
    (count) => {
      const manager = managerWith(count)

      for (const [outerTarget, innerTarget] of [
        ['outter-half-major', 'inner-half-minor'],
        ['outter-half-minor', 'inner-half-major'],
      ] as const) {
        const outer = positions(manager, outerTarget)
        const inner = positions(manager, innerTarget)
        const perEnd = outer.length / 2

        expect([...outer, ...inner].sort((a, b) => a - b)).toEqual(row(count))
        expect(outer).toEqual([...row(count).slice(0, perEnd), ...row(count).slice(count - perEnd)])
        expect(Math.abs(outer.length - inner.length)).toBeLessThanOrEqual(2)
      }
      expect(positions(manager, 'outter-half-major')).toEqual(
        expect.arrayContaining(positions(manager, 'outter-half-minor')),
      )
    },
  )
})
