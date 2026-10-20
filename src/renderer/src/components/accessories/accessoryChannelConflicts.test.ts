import { describe, expect, it } from '@jest/globals'
import {
  accessoryChannelConflicts,
  rigAccessoryConflicts,
  worstConflictLevel,
} from './accessoryChannelConflicts'
import { fixedAccessory, smokeMachine } from '../../../../photonics-dmx/tests/helpers/accessories'
import {
  createMockLightingConfig,
  rgbLight,
} from '../../../../photonics-dmx/tests/helpers/testFixtures'
import type { DmxRig } from '../../../../photonics-dmx/types'

function rig(name: string, active: boolean, masterDimmer: number, extra: Partial<DmxRig> = {}) {
  const light = rgbLight({
    channels: {
      masterDimmer,
      red: masterDimmer + 1,
      green: masterDimmer + 2,
      blue: masterDimmer + 3,
    },
  })
  return {
    id: name,
    name,
    active,
    config: createMockLightingConfig({ frontLights: [light] }),
    ...extra,
  } satisfies DmxRig
}

const onChannel = (channel: number) =>
  smokeMachine({ channels: [{ channel, onValue: 255, offValue: 0 }] })

describe('accessoryChannelConflicts', () => {
  it('finds none when every channel is free', () => {
    expect(accessoryChannelConflicts(onChannel(100), [rig('Stage', true, 1)], [])).toEqual([])
  })

  it('is critical against a light in an active rig and a warning against an inactive one', () => {
    const conflicts = accessoryChannelConflicts(
      onChannel(2),
      [rig('Stage', true, 1), rig('Spare', false, 1)],
      [],
    )

    expect(conflicts).toEqual([
      { channel: 2, level: 'critical', with: 'Stage' },
      { channel: 2, level: 'warning', with: 'Spare' },
    ])
    expect(worstConflictLevel(conflicts)).toBe('critical')
  })

  it('checks a fixed value accessory the same way', () => {
    const accessory = fixedAccessory({ channels: [{ channel: 3, value: 10 }] })

    expect(accessoryChannelConflicts(accessory, [rig('Spare', false, 1)], [])).toEqual([
      { channel: 3, level: 'warning', with: 'Spare' },
    ])
  })

  it('ignores a rig on outputs the accessory never reaches', () => {
    const accessory = { ...onChannel(2), outputs: ['artnet' as const] }

    expect(
      accessoryChannelConflicts(accessory, [rig('Stage', true, 1, { outputs: ['sacn'] })], []),
    ).toEqual([])
  })

  it('is critical against another enabled accessory and ignores a disabled one', () => {
    const other = { ...onChannel(100), id: 'other', name: 'Sparks' }

    expect(accessoryChannelConflicts(onChannel(100), [], [other])).toEqual([
      { channel: 100, level: 'critical', with: 'Sparks' },
    ])
    expect(accessoryChannelConflicts(onChannel(100), [], [{ ...other, enabled: false }])).toEqual(
      [],
    )
  })
})

describe('rigAccessoryConflicts', () => {
  it('names each enabled accessory on a rig channel, critical while the rig is active', () => {
    const fogger = onChannel(2)
    const sparks = { ...onChannel(4), id: 'sparks', name: 'Sparks' }

    expect(rigAccessoryConflicts(rig('Stage', true, 1), [sparks, fogger])).toEqual([
      { channel: 2, level: 'critical', with: 'Fogger' },
      { channel: 4, level: 'critical', with: 'Sparks' },
    ])
    expect(rigAccessoryConflicts(rig('Spare', false, 1), [fogger])).toEqual([
      { channel: 2, level: 'warning', with: 'Fogger' },
    ])
  })

  it('ignores a disabled accessory and one on outputs the rig never reaches', () => {
    const off = { ...onChannel(2), enabled: false }
    const elsewhere = { ...onChannel(3), outputs: ['artnet' as const] }

    expect(
      rigAccessoryConflicts(rig('Stage', true, 1, { outputs: ['sacn'] }), [off, elsewhere]),
    ).toEqual([])
  })
})
