import { describe, expect, it } from '@jest/globals'
import {
  ConfigStrobeType,
  DEFAULT_MOVING_HEAD_FIXTURE_CONFIG,
  DEFAULT_STROBE_CHANNEL_VALUES,
  FixtureTypes,
} from '../types'
import type {
  DmxFixture,
  DmxLight,
  DmxRig,
  DmxRigsConfig,
  ExtraChannel,
  RgbFixture,
  RgbLight,
} from '../types'
import {
  channelsOutsideUniverse,
  deriveChannelLayoutForMaster,
  deriveExtraChannelsForMaster,
  maxMasterDimmerForTemplate,
  resolveStrobeValues,
  syncDmxLightWithTemplate,
  syncLightingConfigurationWithUserLights,
  syncRigsConfigWithUserLights,
  templateChannelSpan,
} from './rigTemplateSync'

const baseRgbLight: RgbLight = {
  id: 'l-1',
  fixtureId: 'tpl-rgb',
  position: 1,
  fixture: FixtureTypes.RGB,
  label: 'PAR 1',
  name: 'PAR 1',
  isStrobeEnabled: false,
  group: 'front',
  universe: 1,
  mount: 'floor',
  channels: { masterDimmer: 11, red: 12, green: 13, blue: 14 },
}

const baseRgbTemplate: RgbFixture = {
  id: 'tpl-rgb',
  position: 0,
  fixture: FixtureTypes.RGB,
  label: 'PAR 1',
  name: 'PAR 1',
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
}

describe('syncDmxLightWithTemplate', () => {
  it('returns an orphaned light with a master unchanged', () => {
    const { light, changed } = syncDmxLightWithTemplate(baseRgbLight, undefined)
    expect(changed).toBe(false)
    expect(light).toBe(baseRgbLight)
  })

  it('leaves every channel of an orphaned light with no master at 0', () => {
    const orphan: DmxLight = {
      ...baseRgbLight,
      channels: { masterDimmer: 0, red: 1, green: 2, blue: 3, strobeChannel: 4 },
      extraChannels: [{ type: 'fixed', channel: 5, value: 200 }],
    }
    const { light, changed } = syncDmxLightWithTemplate(orphan, undefined)
    expect(changed).toBe(true)
    expect(light.channels).toEqual({ masterDimmer: 0, red: 0, green: 0, blue: 0, strobeChannel: 0 })
    expect(light.extraChannels).toEqual([{ type: 'fixed', channel: 0, value: 200 }])
  })

  it('returns same reference when rig already matches template', () => {
    const { light, changed } = syncDmxLightWithTemplate(baseRgbLight, baseRgbTemplate)
    expect(changed).toBe(false)
    expect(light).toBe(baseRgbLight)
  })

  it('adds a strobe channel using the template offset when the template now has one', () => {
    const template: DmxFixture = {
      ...baseRgbTemplate,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
      strobeValues: { slow: 10, medium: 100, fast: 200, fastest: 250 },
    }
    const { light, changed } = syncDmxLightWithTemplate(baseRgbLight, template)
    expect(changed).toBe(true)
    // master dimmer was 11; template strobe offset = 5 − 1 = 4; expected = 11 + 4 = 15
    expect(light.channels).toHaveProperty('strobeChannel', 15)
    expect(light).not.toHaveProperty('strobeValues')
    // per-light values preserved
    expect(light.channels).toMatchObject({ masterDimmer: 11, red: 12 })
  })

  it('propagates a template channel-offset re-layout to existing rig lights (Fix 4)', () => {
    // Rig light persisted with offsets red=+1,green=+2,blue=+3 from master 11 → 12/13/14.
    const rigLight: DmxLight = {
      ...baseRgbLight,
      channels: { masterDimmer: 11, red: 12, green: 13, blue: 14 },
    }
    // Template re-wired: red is now +3, green +4, blue +5 from its master dimmer.
    const reLaidOutTemplate: DmxFixture = {
      ...baseRgbTemplate,
      channels: { masterDimmer: 1, red: 4, green: 5, blue: 6 },
    }
    const { light, changed } = syncDmxLightWithTemplate(rigLight, reLaidOutTemplate)
    expect(changed).toBe(true)
    // masterDimmer is rig-owned (DMX start address), unchanged.
    // Every other channel re-derived from the template's new offsets: 11 + (templateCh - 1).
    expect(light.channels).toMatchObject({ masterDimmer: 11, red: 14, green: 15, blue: 16 })
  })

  it('removes a strobe channel and clears strobeValues when the template drops the channel', () => {
    const lightWithStrobe: DmxLight = {
      ...baseRgbLight,
      channels: {
        masterDimmer: 11,
        red: 12,
        green: 13,
        blue: 14,
        strobeChannel: 15,
      },
      strobeValues: { slow: 30, medium: 90, fast: 180, fastest: 240 },
    }
    const { light, changed } = syncDmxLightWithTemplate(lightWithStrobe, baseRgbTemplate)
    expect(changed).toBe(true)
    expect(light.channels).not.toHaveProperty('strobeChannel')
    expect(light.strobeValues).toBeUndefined()
  })

  it('drops strobe speed values when the template is a dedicated strobe', () => {
    const rgbStrobeLight: DmxLight = {
      ...baseRgbLight,
      channels: { masterDimmer: 11, red: 12, green: 13, blue: 14, strobeChannel: 15 },
      strobeValues: { slow: 30, medium: 90, fast: 180, fastest: 240 },
    }
    const strobeTemplate: DmxFixture = {
      ...baseRgbTemplate,
      fixture: FixtureTypes.STROBE,
      channels: { masterDimmer: 1, strobeChannel: 2 },
    }
    const { light } = syncDmxLightWithTemplate(rgbStrobeLight, strobeTemplate)
    expect(light.fixture).toBe(FixtureTypes.STROBE)
    expect(light.strobeValues).toBeUndefined()
  })

  it('gives a dedicated strobe none of its template strobe speed values', () => {
    const strobeLight: DmxLight = {
      ...baseRgbLight,
      fixture: FixtureTypes.STROBE,
      channels: { masterDimmer: 11, strobeChannel: 12 },
    }
    const strobeTemplate: DmxFixture = {
      ...baseRgbTemplate,
      fixture: FixtureTypes.STROBE,
      channels: { masterDimmer: 1, strobeChannel: 2 },
      strobeValues: { slow: 10, medium: 100, fast: 200, fastest: 250 },
    }
    const { light } = syncDmxLightWithTemplate(strobeLight, strobeTemplate)
    expect(light.strobeValues).toBeUndefined()
  })

  it('preserves a per-light strobeValues override; never overwrites with template defaults', () => {
    const template: DmxFixture = {
      ...baseRgbTemplate,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
      strobeValues: { slow: 10, medium: 100, fast: 200, fastest: 250 },
    }
    const lightWithOverride: DmxLight = {
      ...baseRgbLight,
      channels: {
        masterDimmer: 11,
        red: 12,
        green: 13,
        blue: 14,
        strobeChannel: 15,
      },
      strobeValues: { slow: 1, medium: 2, fast: 3, fastest: 4 },
    }
    const { light } = syncDmxLightWithTemplate(lightWithOverride, template)
    // per-light override preserved verbatim
    expect(light.strobeValues).toEqual({ slow: 1, medium: 2, fast: 3, fastest: 4 })
  })

  it('upgrades fixture type RGB → RGBMH by adding pan/tilt from the template offset', () => {
    const mhTemplate: DmxFixture = {
      ...baseRgbTemplate,
      fixture: FixtureTypes.RGBMH,
      label: 'MH PAR',
      name: 'MH PAR',
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
    }
    const { light, changed } = syncDmxLightWithTemplate(baseRgbLight, mhTemplate)
    expect(changed).toBe(true)
    expect(light.fixture).toBe(FixtureTypes.RGBMH)
    expect(light.label).toBe('MH PAR')
    expect(light.name).toBe('MH PAR')
    expect(light.channels).toMatchObject({ pan: 15, tilt: 16 }) // 11 + (5 - 1)
  })

  it('changes an RGB rig light to a single channel light with only its master dimmer', () => {
    const singleTemplate: DmxFixture = {
      ...baseRgbTemplate,
      fixture: FixtureTypes.SINGLE,
      label: 'Dimmer pack',
      name: 'Dimmer pack',
      channels: { masterDimmer: 1 },
      extraChannels: [{ type: 'dimmer', channel: 2 }],
    }
    const { light, changed } = syncDmxLightWithTemplate(baseRgbLight, singleTemplate)
    expect(changed).toBe(true)
    expect(light.fixture).toBe(FixtureTypes.SINGLE)
    expect(light.channels).toEqual({ masterDimmer: 11 })
    expect(light.extraChannels).toEqual([{ type: 'dimmer', channel: 12 }])
  })

  it('preserves rig-owned fields: id, fixtureId, position, group, universe, mount, isStrobeEnabled, masterDimmer', () => {
    const rigLight: DmxLight = {
      ...baseRgbLight,
      isStrobeEnabled: true, // diverged from template (layout-level "Use as strobe")
      mount: 'ceiling',
    }
    const template: DmxFixture = {
      ...baseRgbTemplate,
      isStrobeEnabled: false,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
    }
    const { light } = syncDmxLightWithTemplate(rigLight, template)
    expect(light.id).toBe(rigLight.id)
    expect(light.fixtureId).toBe(rigLight.fixtureId)
    expect(light.position).toBe(rigLight.position)
    expect(light.group).toBe(rigLight.group)
    expect(light.universe).toBe(rigLight.universe)
    expect(light.mount).toBe(rigLight.mount)
    expect(light.isStrobeEnabled).toBe(true) // rig-owned post-creation
    expect(light.channels).toHaveProperty('masterDimmer', 11)
  })

  it('preserves rig-side moving-head calibration when both have a config', () => {
    const calibratedLight: DmxLight = {
      ...baseRgbLight,
      fixture: FixtureTypes.RGBMH,
      channels: {
        masterDimmer: 11,
        red: 12,
        green: 13,
        blue: 14,
        pan: 15,
        tilt: 16,
      },
      config: { ...DEFAULT_MOVING_HEAD_FIXTURE_CONFIG, panHome: 75, tiltHome: 25 },
    }
    const template: DmxFixture = {
      ...baseRgbTemplate,
      fixture: FixtureTypes.RGBMH,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
      config: { ...DEFAULT_MOVING_HEAD_FIXTURE_CONFIG },
    }
    const { light } = syncDmxLightWithTemplate(calibratedLight, template)
    expect(light.config?.panHome).toBe(75)
    expect(light.config?.tiltHome).toBe(25)
  })

  it('adopts template config defaults when rig has no config (e.g. fixture-type changed to MH)', () => {
    const rigLight: DmxLight = { ...baseRgbLight, config: undefined }
    const mhTemplate: DmxFixture = {
      ...baseRgbTemplate,
      fixture: FixtureTypes.RGBMH,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
      config: { ...DEFAULT_MOVING_HEAD_FIXTURE_CONFIG, panHome: 33 },
    }
    const { light, changed } = syncDmxLightWithTemplate(rigLight, mhTemplate)
    expect(changed).toBe(true)
    expect(light.config?.panHome).toBe(33)
  })

  it('drops stale rig config when the template no longer has one (e.g. MH → RGB)', () => {
    const rigLight: DmxLight = {
      ...baseRgbLight,
      config: { ...DEFAULT_MOVING_HEAD_FIXTURE_CONFIG, panHome: 70 },
    }
    const { light, changed } = syncDmxLightWithTemplate(rigLight, baseRgbTemplate)
    expect(changed).toBe(true)
    expect(light.config).toBeUndefined()
  })

  it("keeps a light following its template's strobe values across a template edit", () => {
    const template: DmxFixture = {
      ...baseRgbTemplate,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
      strobeValues: { slow: 60, medium: 128, fast: 192, fastest: 255 },
    }
    const placed = syncDmxLightWithTemplate(baseRgbLight, template).light
    const edited = { ...template, strobeValues: { ...template.strobeValues!, slow: 30 } }

    const { light } = syncDmxLightWithTemplate(placed, edited)

    expect(light).not.toHaveProperty('strobeValues')
    expect(resolveStrobeValues(light, edited).slow).toBe(30)
  })

  it('derives extraChannels onto the rig light by the master-dimmer offset model', () => {
    const template: DmxFixture = {
      ...baseRgbTemplate,
      extraChannels: [
        { type: 'amber', channel: 5 },
        { type: 'fixed', channel: 6, value: 200 },
      ],
    }
    const { light, changed } = syncDmxLightWithTemplate(baseRgbLight, template)
    expect(changed).toBe(true)
    // rig master 11, template master 1 → offset +10 on each extra channel; type/value verbatim.
    expect(light.extraChannels).toEqual([
      { type: 'amber', channel: 15 },
      { type: 'fixed', channel: 16, value: 200 },
    ])
  })

  it('copies a dimmer extra channel type verbatim at the derived address', () => {
    const template: DmxFixture = {
      ...baseRgbTemplate,
      extraChannels: [{ type: 'dimmer', channel: 5 }],
    }
    const { light } = syncDmxLightWithTemplate(baseRgbLight, template)
    expect(light.extraChannels).toEqual([{ type: 'dimmer', channel: 15 }])
  })

  it('preserves duplicate extra-channel order and copies value verbatim', () => {
    const template: DmxFixture = {
      ...baseRgbTemplate,
      extraChannels: [
        { type: 'red', channel: 5 },
        { type: 'red', channel: 6 },
      ],
    }
    const { light } = syncDmxLightWithTemplate(baseRgbLight, template)
    expect(light.extraChannels).toEqual([
      { type: 'red', channel: 15 },
      { type: 'red', channel: 16 },
    ])
  })

  it('passes an unassigned (0) extra channel through as 0 and collapses a negative offset to 0', () => {
    const lowMasterLight: DmxLight = {
      ...baseRgbLight,
      channels: { masterDimmer: 2, red: 3, green: 4, blue: 5 },
    }
    const template: DmxFixture = {
      ...baseRgbTemplate,
      channels: { masterDimmer: 10, red: 11, green: 12, blue: 13 },
      extraChannels: [
        { type: 'amber', channel: 0 }, // unassigned → stays 0
        { type: 'white', channel: 5 }, // 2 + (5 - 10) = -3 → collapses to 0
      ],
    }
    const { light } = syncDmxLightWithTemplate(lowMasterLight, template)
    expect(light.extraChannels).toEqual([
      { type: 'amber', channel: 0 },
      { type: 'white', channel: 0 },
    ])
  })

  it('collapses an extra channel derived past the end of the universe to 0', () => {
    const highMasterLight: DmxLight = {
      ...baseRgbLight,
      channels: { masterDimmer: 508, red: 509, green: 510, blue: 511 },
    }
    const template: DmxFixture = {
      ...baseRgbTemplate,
      extraChannels: [
        { type: 'amber', channel: 5 }, // 508 + (5 - 1) = 512 → the last legal address
        { type: 'white', channel: 6 }, // 508 + (6 - 1) = 513 → past the universe
      ],
    }
    const { light } = syncDmxLightWithTemplate(highMasterLight, template)
    // 0, never 512: clamping to the bound would put white on amber's address and misroute output.
    expect(light.extraChannels).toEqual([
      { type: 'amber', channel: 512 },
      { type: 'white', channel: 0 },
    ])
  })

  it('collapses base channels derived past the end of the universe to 0', () => {
    const highMasterLight: DmxLight = {
      ...baseRgbLight,
      channels: { masterDimmer: 510, red: 511, green: 512, blue: 513 },
    }
    const { light } = syncDmxLightWithTemplate(highMasterLight, baseRgbTemplate)
    // 510 + (4 - 1) = 513 → unassigned, so the fixture reads as invalid rather than doubling up
    expect(light.channels).toMatchObject({ masterDimmer: 510, red: 511, green: 512, blue: 0 })
  })

  it('keeps an unassigned (0) base channel on the template at 0 on the rig light', () => {
    const lightAtFive: DmxLight = {
      ...baseRgbLight,
      channels: { masterDimmer: 5, red: 6, green: 7, blue: 8 },
    }
    const template: DmxFixture = {
      ...baseRgbTemplate,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 0 },
    }
    const { light } = syncDmxLightWithTemplate(lightAtFive, template)
    expect(light.channels).toEqual({ masterDimmer: 5, red: 6, green: 7, blue: 8, strobeChannel: 0 })
  })

  it('leaves every channel of a rig light with no master address at 0', () => {
    const unaddressed: DmxLight = {
      ...baseRgbLight,
      channels: { masterDimmer: 0, red: 12, green: 13, blue: 14 },
    }
    const template: DmxFixture = {
      ...baseRgbTemplate,
      extraChannels: [{ type: 'fixed', channel: 5, value: 200 }],
    }
    const { light } = syncDmxLightWithTemplate(unaddressed, template)
    expect(light.channels).toEqual({ masterDimmer: 0, red: 0, green: 0, blue: 0 })
    expect(light.extraChannels).toEqual([{ type: 'fixed', channel: 0, value: 200 }])
  })

  it('leaves a rig light unplaced at its own master while its template has no master', () => {
    const shifted: DmxLight = {
      ...baseRgbLight,
      channels: { masterDimmer: 5, red: 7, green: 8, blue: 9 },
    }
    const noMaster: DmxFixture = {
      ...baseRgbTemplate,
      channels: { masterDimmer: 0, red: 2, green: 3, blue: 4 },
      extraChannels: [{ type: 'fixed', channel: 6, value: 200 }],
    }
    const { light, changed } = syncDmxLightWithTemplate(shifted, noMaster)
    expect(changed).toBe(true)
    expect(light).toMatchObject({ unplaced: true })
    expect(light.channels).toEqual({ masterDimmer: 5, red: 0, green: 0, blue: 0 })
    expect(light.extraChannels).toEqual([{ type: 'fixed', channel: 0, value: 200 }])
  })

  it('places a rig light from its kept master once its template has a master again', () => {
    const noMaster: DmxFixture = {
      ...baseRgbTemplate,
      channels: { masterDimmer: 0, red: 2, green: 3, blue: 4 },
    }
    const unplaced = syncDmxLightWithTemplate(baseRgbLight, noMaster).light
    const { light } = syncDmxLightWithTemplate(unplaced, baseRgbTemplate)
    expect(light).toEqual(baseRgbLight)
    expect('unplaced' in light).toBe(false)
  })

  it('removes rig extraChannels when the template drops them', () => {
    const rigLight: DmxLight = {
      ...baseRgbLight,
      extraChannels: [{ type: 'amber', channel: 15 }],
    }
    const { light, changed } = syncDmxLightWithTemplate(rigLight, baseRgbTemplate)
    expect(changed).toBe(true)
    expect(light.extraChannels).toBeUndefined()
    expect('extraChannels' in light).toBe(false)
  })

  it('is a no-op (same reference) when a template with no extras matches a rig light with none', () => {
    const { light, changed } = syncDmxLightWithTemplate(baseRgbLight, baseRgbTemplate)
    expect(changed).toBe(false)
    expect(light).toBe(baseRgbLight)
  })

  it('materialises template brightness scaling onto the rig light', () => {
    const template: DmxFixture = {
      ...baseRgbTemplate,
      brightnessScaling: { green: 80, blue: 50 },
      extraChannels: [{ type: 'amber', channel: 5, scale: 60 }],
    }
    const { light, changed } = syncDmxLightWithTemplate(baseRgbLight, template)
    expect(changed).toBe(true)
    expect(light.brightnessScaling).toEqual({ green: 80, blue: 50 })
    // The extra's scale is template-owned and rides through the channel-offset derivation.
    expect(light.extraChannels).toEqual([{ type: 'amber', channel: 15, scale: 60 }])
  })

  it('replaces rig scaling when the template changes it and removes it when the template drops it', () => {
    const scaled: DmxLight = { ...baseRgbLight, brightnessScaling: { red: 40 } }

    const retrimmed = syncDmxLightWithTemplate(scaled, {
      ...baseRgbTemplate,
      brightnessScaling: { red: 90 },
    })
    expect(retrimmed.changed).toBe(true)
    expect(retrimmed.light.brightnessScaling).toEqual({ red: 90 })

    const cleared = syncDmxLightWithTemplate(scaled, baseRgbTemplate)
    expect(cleared.changed).toBe(true)
    expect('brightnessScaling' in cleared.light).toBe(false)
  })

  it('is a no-op when rig and template already carry the same scaling', () => {
    const template: DmxFixture = { ...baseRgbTemplate, brightnessScaling: { blue: 70 } }
    const scaled: DmxLight = { ...baseRgbLight, brightnessScaling: { blue: 70 } }
    const { light, changed } = syncDmxLightWithTemplate(scaled, template)
    expect(changed).toBe(false)
    expect(light).toBe(scaled)
  })
})

describe('syncLightingConfigurationWithUserLights', () => {
  const template: DmxFixture = {
    ...baseRgbTemplate,
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
    strobeValues: { slow: 10, medium: 100, fast: 200, fastest: 250 },
  }

  it('returns same reference when no light needs syncing', () => {
    const inSync: DmxLight = {
      ...baseRgbLight,
      channels: {
        masterDimmer: 11,
        red: 12,
        green: 13,
        blue: 14,
        strobeChannel: 15,
      },
      strobeValues: { slow: 10, medium: 100, fast: 200, fastest: 250 },
    }
    const config = {
      numLights: 1,
      lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
      strobeType: ConfigStrobeType.None,
      frontLights: [inSync],
      backLights: [],
      strobeLights: [],
    }
    const { config: next, changed } = syncLightingConfigurationWithUserLights(config, [template])
    expect(changed).toBe(false)
    expect(next).toBe(config)
  })

  it('syncs lights across all three arrays', () => {
    const stale: DmxLight = { ...baseRgbLight }
    const config = {
      numLights: 3,
      lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
      strobeType: ConfigStrobeType.AllCapable,
      frontLights: [{ ...stale, id: 'f' }],
      backLights: [{ ...stale, id: 'b' }],
      strobeLights: [{ ...stale, id: 's' }],
    }
    const { config: next, changed } = syncLightingConfigurationWithUserLights(config, [template])
    expect(changed).toBe(true)
    for (const arr of [next.frontLights, next.backLights, next.strobeLights]) {
      expect(arr[0]!.channels).toHaveProperty('strobeChannel', 15)
      expect(arr[0]).not.toHaveProperty('strobeValues')
    }
  })
})

describe('resolveStrobeValues', () => {
  const own = { slow: 1, medium: 2, fast: 3, fastest: 4 }
  const templates = { slow: 10, medium: 100, fast: 200, fastest: 250 }

  it("takes the light's own values over its template's", () => {
    expect(resolveStrobeValues({ strobeValues: own }, { strobeValues: templates })).toEqual(own)
  })

  it("takes the template's values for a light with none", () => {
    expect(resolveStrobeValues({}, { strobeValues: templates })).toEqual(templates)
  })

  it('takes the defaults when neither the light nor its template has values', () => {
    expect(resolveStrobeValues({}, {})).toEqual(DEFAULT_STROBE_CHANNEL_VALUES)
    expect(resolveStrobeValues({}, undefined)).toEqual(DEFAULT_STROBE_CHANNEL_VALUES)
  })
})

describe('syncRigsConfigWithUserLights', () => {
  const template: DmxFixture = {
    ...baseRgbTemplate,
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
    strobeValues: { slow: 10, medium: 100, fast: 200, fastest: 250 },
  }

  it('preserves rig identity (same reference) for rigs that did not need syncing', () => {
    const cleanRig: DmxRig = {
      id: 'rig-a',
      name: 'A',
      active: true,
      config: {
        numLights: 0,
        lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
        strobeType: ConfigStrobeType.None,
        frontLights: [],
        backLights: [],
        strobeLights: [],
      },
    }
    const dirtyRig: DmxRig = {
      id: 'rig-b',
      name: 'B',
      active: true,
      config: {
        numLights: 1,
        lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
        strobeType: ConfigStrobeType.AllCapable,
        frontLights: [baseRgbLight],
        backLights: [],
        strobeLights: [],
      },
    }
    const rigsConfig: DmxRigsConfig = { rigs: [cleanRig, dirtyRig], schemaVersion: 3 }
    const { config, changed } = syncRigsConfigWithUserLights(rigsConfig, [template])
    expect(changed).toBe(true)
    expect(config.rigs[0]).toBe(cleanRig)
    expect(config.rigs[1]).not.toBe(dirtyRig)
    expect(config.rigs[1]!.config.frontLights[0]!.channels).toHaveProperty('strobeChannel', 15)
  })

  it('returns same reference when no rigs needed syncing', () => {
    const rigsConfig: DmxRigsConfig = { rigs: [], schemaVersion: 3 }
    const { config, changed } = syncRigsConfigWithUserLights(rigsConfig, [template])
    expect(changed).toBe(false)
    expect(config).toBe(rigsConfig)
  })
})

describe('templateChannelSpan / maxMasterDimmerForTemplate', () => {
  it('measures the span across base and added channels', () => {
    // master 1, red 2, green 3, blue 4 → widest base offset is +3
    expect(templateChannelSpan(baseRgbTemplate)).toBe(3)
    expect(maxMasterDimmerForTemplate(baseRgbTemplate)).toBe(509)
  })

  it('counts an added channel that reaches beyond the base channels', () => {
    const template: DmxFixture = {
      ...baseRgbTemplate,
      extraChannels: [{ type: 'amber', channel: 9 }], // offset +8, wider than the base +3
    }
    expect(templateChannelSpan(template)).toBe(8)
    expect(maxMasterDimmerForTemplate(template)).toBe(504)
  })

  it('ignores an unassigned added channel, which occupies nothing', () => {
    const template: DmxFixture = {
      ...baseRgbTemplate,
      extraChannels: [{ type: 'amber', channel: 0 }],
    }
    expect(templateChannelSpan(template)).toBe(3)
  })

  it('gives a template with no master no span, since it places nothing above the master', () => {
    const template: DmxFixture = {
      ...baseRgbTemplate,
      channels: { masterDimmer: 0, red: 2, green: 3, blue: 4 },
      extraChannels: [{ type: 'amber', channel: 9 }],
    }
    expect(templateChannelSpan(template)).toBe(0)
    expect(maxMasterDimmerForTemplate(template)).toBe(512)
  })

  it('never returns a max below 1, even for an absurdly wide template', () => {
    const template: DmxFixture = {
      ...baseRgbTemplate,
      extraChannels: [{ type: 'amber', channel: 900 }],
    }
    expect(maxMasterDimmerForTemplate(template)).toBe(1)
  })
})

describe('deriveChannelLayoutForMaster', () => {
  it('applies the template offsets to the given master dimmer', () => {
    expect(deriveChannelLayoutForMaster(baseRgbTemplate, 11)).toEqual({
      fixture: FixtureTypes.RGB,
      channels: {
        masterDimmer: 11,
        red: 12,
        green: 13,
        blue: 14,
      },
    })
  })

  it('gives a single channel light only the given master dimmer', () => {
    const single: DmxFixture = {
      ...baseRgbTemplate,
      fixture: FixtureTypes.SINGLE,
      channels: { masterDimmer: 1 },
    }
    expect(deriveChannelLayoutForMaster(single, 40)).toEqual({
      fixture: FixtureTypes.SINGLE,
      channels: { masterDimmer: 40 },
    })
  })

  it('collapses channels past the universe to 0 rather than piling them onto 512', () => {
    const derived = deriveChannelLayoutForMaster(baseRgbTemplate, 510)
    expect(derived).toEqual({
      fixture: FixtureTypes.RGB,
      channels: { masterDimmer: 510, red: 511, green: 512, blue: 0 },
    })
  })

  it('keeps every unassigned template channel at 0', () => {
    const movingHead: DmxFixture = {
      ...baseRgbTemplate,
      fixture: FixtureTypes.RGBMH,
      channels: { masterDimmer: 1, red: 2, green: 0, blue: 4, pan: 0, tilt: 0, strobeChannel: 0 },
    }
    expect(deriveChannelLayoutForMaster(movingHead, 5)).toEqual({
      fixture: FixtureTypes.RGBMH,
      channels: { masterDimmer: 5, red: 6, green: 0, blue: 8, pan: 0, tilt: 0, strobeChannel: 0 },
    })
  })

  it.each([0, -3, 513, 600, Number.NaN])('derives every channel as 0 for master %p', (master) => {
    const withStrobe: DmxFixture = {
      ...baseRgbTemplate,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
    }
    expect(deriveChannelLayoutForMaster(withStrobe, master)).toEqual({
      fixture: FixtureTypes.RGB,
      channels: { masterDimmer: 0, red: 0, green: 0, blue: 0, strobeChannel: 0 },
    })
  })
  it.each([0, -1, 2.5, 513])(
    'derives every channel but the master as 0 for template master %p',
    (templateMaster) => {
      const noMaster: DmxFixture = {
        ...baseRgbTemplate,
        channels: { masterDimmer: templateMaster, red: 2, green: 3, blue: 4, strobeChannel: 5 },
      }
      expect(deriveChannelLayoutForMaster(noMaster, 5)).toEqual({
        fixture: FixtureTypes.RGB,
        channels: { masterDimmer: 5, red: 0, green: 0, blue: 0, strobeChannel: 0 },
      })
    },
  )
})

describe('syncDmxLightWithTemplate for a custom light', () => {
  const template: DmxFixture = {
    ...baseRgbTemplate,
    id: 'tpl-custom',
    fixture: FixtureTypes.CUSTOM,
    channels: {},
    extraChannels: [
      { type: 'red', channel: 1 },
      { type: 'green', channel: 2 },
      { type: 'dimmer', channel: 4 },
      { type: 'uv', channel: 0 },
    ],
  }
  const lightAt = (address: number): DmxLight => ({
    ...baseRgbLight,
    fixtureId: 'tpl-custom',
    fixture: FixtureTypes.CUSTOM,
    channels: {},
    extraChannels: [{ type: 'red', channel: address }],
  })

  it('places every channel from the address its first channel holds', () => {
    const { light } = syncDmxLightWithTemplate(lightAt(17), template)

    expect(light.extraChannels).toEqual([
      { type: 'red', channel: 17 },
      { type: 'green', channel: 18 },
      { type: 'dimmer', channel: 20 },
      { type: 'uv', channel: 0 },
    ])
    expect(light.unplaced).toBeUndefined()
  })

  it('is settled once placed', () => {
    const { light } = syncDmxLightWithTemplate(lightAt(17), template)

    expect(syncDmxLightWithTemplate(light, template)).toEqual({ light, changed: false })
  })

  it('takes the master dimmer of a light that was not custom as its address', () => {
    const { light } = syncDmxLightWithTemplate(
      { ...baseRgbLight, fixtureId: 'tpl-custom' },
      template,
    )

    expect(light.fixture).toBe(FixtureTypes.CUSTOM)
    expect(light.channels).toEqual({})
    expect(light.extraChannels?.[0]).toEqual({ type: 'red', channel: 11 })
  })

  it('keeps the address of an unplaced light whose template has no first channel', () => {
    const noFirst: DmxFixture = {
      ...template,
      extraChannels: [
        { type: 'red', channel: 0 },
        { type: 'green', channel: 2 },
      ],
    }

    const { light } = syncDmxLightWithTemplate(lightAt(17), noFirst)

    expect(light.unplaced).toBe(true)
    expect(light.extraChannels).toEqual([
      { type: 'red', channel: 17 },
      { type: 'green', channel: 0 },
    ])
  })

  it('keeps the address of an unplaced light whose template has no channels', () => {
    const { extraChannels: _extraChannels, ...empty } = template

    const { light } = syncDmxLightWithTemplate(lightAt(17), empty)

    expect(light.unplaced).toBe(true)
    expect(light.extraChannels).toEqual([{ type: 'dimmer', channel: 17 }])
  })

  it('hands its address to the master dimmer once its template is not custom', () => {
    const { light } = syncDmxLightWithTemplate(lightAt(17), {
      ...baseRgbTemplate,
      id: 'tpl-custom',
    })

    expect(light.channels).toEqual({ masterDimmer: 17, red: 18, green: 19, blue: 20 })
    expect(light.extraChannels).toBeUndefined()
  })
})

describe('channelsOutsideUniverse', () => {
  const template: RgbFixture = {
    ...baseRgbTemplate,
    extraChannels: [
      { type: 'white', channel: 5 },
      { type: 'amber', channel: 0 },
    ],
  }
  const lightAt = (master: number): DmxLight =>
    syncDmxLightWithTemplate(
      { ...baseRgbLight, channels: { ...baseRgbLight.channels, masterDimmer: master } },
      template,
    ).light

  it('is empty for a light whose channels all fit', () => {
    expect(channelsOutsideUniverse(lightAt(508), template)).toEqual([])
  })

  it('names the base and added channels the address leaves no room for', () => {
    expect(channelsOutsideUniverse(lightAt(510), template)).toEqual([
      'blue',
      'extra channel 1 (white)',
    ])
  })

  it('leaves out a channel the template has at 0', () => {
    const noGreen: RgbFixture = {
      ...template,
      channels: { ...template.channels, green: 0 },
    }
    const light = syncDmxLightWithTemplate(lightAt(11), noGreen).light
    expect(channelsOutsideUniverse(light, noGreen)).toEqual([])
  })

  it('is empty when the light or the template has no master', () => {
    const noMaster: RgbFixture = {
      ...template,
      channels: { ...template.channels, masterDimmer: 0 },
    }
    expect(channelsOutsideUniverse(lightAt(0), template)).toEqual([])
    expect(channelsOutsideUniverse(lightAt(11), noMaster)).toEqual([])
  })
})

describe('deriveExtraChannelsForMaster', () => {
  it('derives every added channel as 0 for a master that is not an address', () => {
    const extras: ExtraChannel[] = [
      { type: 'white', channel: 5 },
      { type: 'fixed', channel: 6, value: 40 },
    ]
    expect(deriveExtraChannelsForMaster(extras, 1, 0)).toEqual([
      { type: 'white', channel: 0 },
      { type: 'fixed', channel: 0, value: 40 },
    ])
  })

  it('derives every added channel as 0 when the template has no master', () => {
    const extras: ExtraChannel[] = [{ type: 'white', channel: 5 }]
    expect(deriveExtraChannelsForMaster(extras, 0, 11)).toEqual([{ type: 'white', channel: 0 }])
  })
})
