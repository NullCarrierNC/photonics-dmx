import { describe, expect, it } from '@jest/globals'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { ConfigStrobeType, FixtureTypes } from '../../types'
import type { DmxLight, LightingConfiguration } from '../../types'
import { rgbLight, strobeLight } from '../helpers/testFixtures'

function strobeRow(id: string, isStrobeEnabled: boolean, position: number): DmxLight {
  return {
    id,
    fixtureId: 'tpl-1',
    position,
    fixture: FixtureTypes.RGB,
    label: id,
    name: id,
    isStrobeEnabled,
    group: 'strobe',
    universe: 1,
    mount: 'floor',
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
  }
}

function makeConfig(
  strobeLights: DmxLight[],
  strobeType = ConfigStrobeType.AllCapable,
): LightingConfiguration {
  return {
    numLights: strobeLights.length,
    lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
    strobeType,
    frontLights: [],
    backLights: [],
    strobeLights,
  }
}

describe('DmxLightManager strobe group gating', () => {
  it("excludes RGB lights that aren't strobe-enabled from the 'strobe' group", () => {
    const mgr = new DmxLightManager(
      makeConfig([
        strobeRow('on-1', true, 1),
        strobeRow('off-1', false, 2),
        strobeRow('on-2', true, 3),
      ]),
    )
    const ids = mgr.getLightsInGroup('strobe').map((l) => l.id)
    expect(ids).toEqual(['on-1', 'on-2'])
  })

  it("returns an empty 'strobe' group when no strobe-array light is enabled", () => {
    const mgr = new DmxLightManager(makeConfig([strobeRow('off-1', false, 1)]))
    expect(mgr.getLightsInGroup('strobe')).toEqual([])
  })
})

describe("the 'strobe' group by strobe mode", () => {
  const marked = rgbLight({ id: 'marked', position: 1, isStrobeEnabled: true })
  const unmarked = rgbLight({ id: 'unmarked', position: 2, isStrobeEnabled: false })
  const physical = strobeLight({ id: 'physical', position: 3, isStrobeEnabled: false })

  it.each([
    [ConfigStrobeType.None, []],
    [ConfigStrobeType.Dedicated, ['physical']],
    [ConfigStrobeType.AllCapable, ['marked', 'physical']],
  ])('holds the lights a %s rig strobes', (strobeType, expected) => {
    const mgr = new DmxLightManager({
      ...makeConfig([], strobeType),
      frontLights: [marked, unmarked, { ...physical, group: 'front' }],
      strobeLights: strobeType === ConfigStrobeType.AllCapable ? [marked] : [],
    })
    expect(mgr.getLightsInGroup('strobe').map((l) => l.id)).toEqual(expected)
  })

  it('holds every light in the Dedicated strobe row, marked or not', () => {
    const mgr = new DmxLightManager(
      makeConfig(
        [
          { ...physical, group: 'strobe' },
          strobeRow('row-marked', true, 4),
          strobeRow('row-unmarked', false, 5),
        ],
        ConfigStrobeType.Dedicated,
      ),
    )
    expect(mgr.getLightsInGroup('strobe').map((l) => l.id)).toEqual([
      'physical',
      'row-marked',
      'row-unmarked',
    ])
  })
})

describe('a light in the Dedicated strobe row', () => {
  it('sits in the strobe group only, never in a front or back grouping', () => {
    const front = rgbLight({ id: 'front', position: 1, isStrobeEnabled: true })
    const mgr = new DmxLightManager({
      ...makeConfig([strobeRow('row-par', false, 2)], ConfigStrobeType.Dedicated),
      frontLights: [front],
      backLights: [rgbLight({ id: 'back', position: 3, group: 'back' })],
    })
    expect(mgr.getLights(['front', 'back'], ['all']).map((l) => l.id)).toEqual(['front', 'back'])
    expect(mgr.getLightsInGroup('strobe').map((l) => l.id)).toEqual(['row-par'])
  })
})

describe('DmxLightManager.getStrobeLightIds', () => {
  const config = makeConfig([
    strobeRow('on-1', true, 1),
    strobeRow('off-1', false, 2),
    strobeRow('on-2', true, 3),
  ])

  it("holds exactly the ids of the 'strobe' group", () => {
    const mgr = new DmxLightManager(config)
    expect([...mgr.getStrobeLightIds()].sort()).toEqual(
      mgr
        .getLightsInGroup('strobe')
        .map((l) => l.id)
        .sort(),
    )
  })

  it('tracks a configuration swap', () => {
    const mgr = new DmxLightManager(config)
    mgr.setConfiguration(makeConfig([strobeRow('later-1', true, 1)]))
    expect([...mgr.getStrobeLightIds()]).toEqual(['later-1'])
  })

  it('empties on shutdown', () => {
    const mgr = new DmxLightManager(config)
    mgr.shutdown()
    expect(mgr.getStrobeLightIds().size).toBe(0)
  })
})
