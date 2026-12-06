import { describe, expect, it } from '@jest/globals'
import {
  applyMasterToFrame,
  buildMasterChannelPlan,
  CONSOLE_CHANNEL_PLAN,
  foldsIntensityIntoColour,
  intensityChannels,
  masterDimmerKind,
  MasterOutputPlans,
} from '../../controllers/masterOutputChannels'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { customLight, rgbLight, singleChannelLight, strobeLight } from '../helpers/testFixtures'
import type { DmxLight, WireSenderId } from '../../types'

describe('masterDimmerKind', () => {
  it('is own for a master address of its own', () => {
    expect(
      masterDimmerKind(rgbLight({ channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } })),
    ).toBe('own')
  })

  it.each([0, 513, 1.5])('is invalid for a master address of %s', (masterDimmer) => {
    expect(
      masterDimmerKind(rgbLight({ channels: { masterDimmer, red: 2, green: 3, blue: 4 } })),
    ).toBe('invalid')
  })

  it('is shared for a master address shared with a colour channel', () => {
    expect(
      masterDimmerKind(rgbLight({ channels: { masterDimmer: 1, red: 1, green: 2, blue: 3 } })),
    ).toBe('shared')
  })

  it('is shared for a master address shared with an added channel', () => {
    const light = rgbLight({
      channels: { masterDimmer: 4, red: 1, green: 2, blue: 3 },
      extraChannels: [{ type: 'white', channel: 4 }],
    })
    expect(masterDimmerKind(light)).toBe('shared')
  })

  it('is own for a master address shared with the strobe channel alone', () => {
    expect(
      masterDimmerKind(
        rgbLight({ channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 1 } }),
      ),
    ).toBe('own')
    expect(masterDimmerKind(strobeLight({ channels: { masterDimmer: 1, strobeChannel: 1 } }))).toBe(
      'own',
    )
  })

  it('is shared for a master address shared with the strobe channel and a colour channel', () => {
    expect(
      masterDimmerKind(
        rgbLight({ channels: { masterDimmer: 1, red: 1, green: 2, blue: 3, strobeChannel: 1 } }),
      ),
    ).toBe('shared')
  })

  it('is shared for a master address a fixed channel pins', () => {
    const light = rgbLight({
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
      extraChannels: [{ type: 'fixed', channel: 1, value: 255 }],
    })
    expect(masterDimmerKind(light)).toBe('shared')
  })

  it('is own for a master address an added dimmer channel shares', () => {
    const light = rgbLight({
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
      extraChannels: [{ type: 'dimmer', channel: 1 }],
    })
    expect(masterDimmerKind(light)).toBe('own')
  })
})

const DIMMER_HEAD = rgbLight({
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
  extraChannels: [
    { type: 'white', channel: 6 },
    { type: 'fixed', channel: 7, value: 200 },
  ],
})
const RGB_ONLY = rgbLight({
  channels: { masterDimmer: 11, red: 11, green: 12, blue: 13 },
  extraChannels: [{ type: 'amber', channel: 14 }],
})

function master(percent: number, blackout = false): MasterOutputState {
  const state = new MasterOutputState()
  state.setDimmerPercent(percent)
  state.setBlackout(blackout)
  return state
}

describe('a custom light', () => {
  const colourOnly = customLight({
    extraChannels: [
      { type: 'red', channel: 1 },
      { type: 'white', channel: 2 },
      { type: 'fixed', channel: 3, value: 9 },
      { type: 'strobe', channel: 6 },
    ],
  })
  const withDimmers = customLight({
    extraChannels: [
      { type: 'red', channel: 1 },
      { type: 'dimmer', channel: 4 },
      { type: 'dimmer', channel: 5 },
    ],
  })

  it('has no master dimmer', () => {
    expect(masterDimmerKind(withDimmers)).toBe('none')
  })

  it('folds its intensity into its colour only without a dimmer channel in use', () => {
    expect(foldsIntensityIntoColour(colourOnly)).toBe(true)
    expect(foldsIntensityIntoColour(withDimmers)).toBe(false)
  })

  it('takes the master level on its dimmer channels, or on its colour without one', () => {
    expect([...buildMasterChannelPlan([withDimmers]).level]).toEqual([4, 5])
    expect([...buildMasterChannelPlan([colourOnly]).level]).toEqual([1, 2])
  })

  describe('with a dimmer channel on the address of another of its channels', () => {
    const onRed = customLight({
      extraChannels: [
        { type: 'dimmer', channel: 1 },
        { type: 'red', channel: 1 },
        { type: 'green', channel: 2 },
        { type: 'blue', channel: 3 },
      ],
    })
    const onFixed = customLight({
      extraChannels: [
        { type: 'dimmer', channel: 1 },
        { type: 'fixed', channel: 1, value: 200 },
        { type: 'red', channel: 2 },
      ],
    })
    const onStrobe = customLight({
      extraChannels: [
        { type: 'dimmer', channel: 1 },
        { type: 'strobe', channel: 1 },
        { type: 'red', channel: 2 },
        { type: 'green', channel: 3 },
        { type: 'blue', channel: 4 },
      ],
    })

    it.each([
      ['a colour', onRed],
      ['a fixed', onFixed],
      ['a strobe speed', onStrobe],
    ])('folds its intensity into its colour on %s channel address', (_label, light) => {
      expect(intensityChannels(light)).toEqual([])
      expect(foldsIntensityIntoColour(light)).toBe(true)
    })

    it('takes the master level on its colour channels', () => {
      expect([...buildMasterChannelPlan([onRed]).level]).toEqual([1, 2, 3])
      expect([...buildMasterChannelPlan([onFixed]).level]).toEqual([2])
      expect([...buildMasterChannelPlan([onStrobe]).level]).toEqual([2, 3, 4])
    })

    it('carries its intensity on another dimmer channel with its address to itself', () => {
      const light = customLight({
        extraChannels: [
          { type: 'dimmer', channel: 1 },
          { type: 'red', channel: 1 },
          { type: 'dimmer', channel: 5 },
        ],
      })

      expect(intensityChannels(light)).toEqual([5])
      expect(foldsIntensityIntoColour(light)).toBe(false)
      expect([...buildMasterChannelPlan([light]).level]).toEqual([5])
    })
  })

  it('carries its intensity on a dimmer channel with its address to itself', () => {
    const light = customLight({
      extraChannels: [
        { type: 'dimmer', channel: 1 },
        { type: 'red', channel: 2 },
        { type: 'green', channel: 3 },
        { type: 'blue', channel: 4 },
      ],
    })

    expect(intensityChannels(light)).toEqual([1])
    expect(foldsIntensityIntoColour(light)).toBe(false)
    expect([...buildMasterChannelPlan([light]).level]).toEqual([1])
  })

  it('counts a dimmer channel beside another channel left at 0', () => {
    const light = customLight({
      extraChannels: [
        { type: 'dimmer', channel: 1 },
        { type: 'red', channel: 0 },
        { type: 'green', channel: 2 },
      ],
    })

    expect(intensityChannels(light)).toEqual([1])
  })
})

describe('buildMasterChannelPlan', () => {
  it('levels the dimmer of a fixture that has one and the colour of one that has none', () => {
    const plan = buildMasterChannelPlan([DIMMER_HEAD, RGB_ONLY])

    expect([...plan.level].sort((a, b) => a - b)).toEqual([1, 11, 12, 13, 14])
    expect(plan.wholeUniverse).toBe(false)
  })

  it('levels the added dimmer channels beside the master dimmer', () => {
    const plan = buildMasterChannelPlan([
      rgbLight({
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
        extraChannels: [
          { type: 'dimmer', channel: 5 },
          { type: 'fixed', channel: 6, value: 9 },
          { type: 'dimmer', channel: 7 },
        ],
      }),
    ])

    expect([...plan.level].sort((a, b) => a - b)).toEqual([1, 5, 7])
  })

  it('levels the added dimmer channels alone where the master address carries no intensity', () => {
    const plan = buildMasterChannelPlan([
      rgbLight({
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 1 },
        extraChannels: [
          { type: 'dimmer', channel: 5 },
          { type: 'white', channel: 6 },
        ],
      }),
      rgbLight({
        channels: { masterDimmer: 0, red: 12, green: 13, blue: 14 },
        extraChannels: [{ type: 'dimmer', channel: 15 }],
      }),
    ])

    expect([...plan.level].sort((a, b) => a - b)).toEqual([5, 15])
  })

  it('levels the colour of a fixture whose master address is shared, not its dimmer channel', () => {
    const plan = buildMasterChannelPlan([
      rgbLight({
        channels: { masterDimmer: 11, red: 11, green: 12, blue: 13 },
        extraChannels: [
          { type: 'dimmer', channel: 15 },
          { type: 'white', channel: 16 },
        ],
      }),
    ])

    expect([...plan.level].sort((a, b) => a - b)).toEqual([11, 12, 13, 16])
    expect(
      applyMasterToFrame({ 11: 200, 12: 0, 13: 100, 15: 255, 16: 80 }, plan, master(50)),
    ).toEqual({ 11: 100, 12: 0, 13: 50, 15: 255, 16: 40 })
  })

  it('levels the one channel of a single channel light', () => {
    const plan = buildMasterChannelPlan([singleChannelLight({ channels: { masterDimmer: 9 } })])

    expect([...plan.level]).toEqual([9])
    expect(applyMasterToFrame({ 9: 200 }, plan, master(50))).toEqual({ 9: 100 })
  })
})

describe('applyMasterToFrame', () => {
  const plan = buildMasterChannelPlan([DIMMER_HEAD, RGB_ONLY])
  const frame = { 1: 255, 2: 200, 3: 100, 4: 40, 5: 150, 6: 60, 7: 200, 11: 200, 12: 100, 14: 80 }

  it('hands the frame back untouched at full output', () => {
    expect(applyMasterToFrame(frame, plan, master(100))).toBe(frame)
  })

  it('scales the level channels', () => {
    expect(applyMasterToFrame(frame, plan, master(50))).toEqual({
      ...frame,
      1: 128,
      11: 100,
      12: 50,
      14: 40,
    })
  })

  it('zeroes every channel on blackout, aim and pinned ones included', () => {
    const out = applyMasterToFrame(frame, plan, master(50, true))

    expect(out).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 11: 0, 12: 0, 14: 0 })
    expect(frame[1]).toBe(255)
  })

  it('leaves a console frame at its values and blacks out the whole universe', () => {
    expect(applyMasterToFrame({ 1: 200 }, CONSOLE_CHANNEL_PLAN, master(50))).toEqual({ 1: 200 })

    const dark = applyMasterToFrame({ 1: 200 }, CONSOLE_CHANNEL_PLAN, master(100, true))
    expect(Object.keys(dark)).toHaveLength(512)
    expect(Object.values(dark).every((value) => value === 0)).toBe(true)
  })
})

describe('the master level on a master address the strobe channel shares', () => {
  it('scales the colour of a par and leaves the strobe value', () => {
    const plan = buildMasterChannelPlan([
      rgbLight({ channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 1 } }),
    ])

    expect(applyMasterToFrame({ 1: 192, 2: 255, 3: 0, 4: 128 }, plan, master(50))).toEqual({
      1: 192,
      2: 128,
      3: 0,
      4: 64,
    })
  })

  it('leaves the one channel of a strobe fixture', () => {
    const plan = buildMasterChannelPlan([
      strobeLight({ channels: { masterDimmer: 1, strobeChannel: 1 } }),
    ])

    expect(applyMasterToFrame({ 1: 192 }, plan, master(50))).toEqual({ 1: 192 })
  })
})

describe('MasterOutputPlans', () => {
  function planned(outputs: WireSenderId[] | undefined, ...fixtures: DmxLight[]) {
    return {
      rig: { outputs },
      manager: { getAllDmxLights: () => new Map(fixtures.map((f) => [f.id, f])) },
    }
  }

  it('plans each wire slot over the rigs routed to it', () => {
    const plans = new MasterOutputPlans(master(50))
    plans.setRigs(
      new Map([
        ['a', planned(undefined, { ...DIMMER_HEAD, id: 'd' })],
        ['b', planned(['artnet'], { ...RGB_ONLY, id: 'r' })],
      ]),
    )

    expect([...plans.slot('sacn').level]).toEqual([1])
    expect([...plans.slot('artnet').level].sort((a, b) => a - b)).toEqual([1, 11, 12, 13, 14])
  })

  it('zeroes the accessory channels on a wire while the accessories switch is off', () => {
    const state = master(100)
    const plans = new MasterOutputPlans(state)
    plans.setRigs(new Map([['a', planned(undefined, DIMMER_HEAD)]]))
    plans.setAccessoryRows([{ channel: 100, value: 255 }])
    const frame = { 1: 255, 2: 200, 100: 255 }

    expect(applyMasterToFrame(frame, plans.slot('sacn'), state)).toBe(frame)
    state.setAccessoriesOutputEnabled(false)
    expect(applyMasterToFrame(frame, plans.slot('sacn'), state)).toEqual({ 1: 255, 2: 200, 100: 0 })
  })

  it('applies each rig plan to its preview buffer', () => {
    const plans = new MasterOutputPlans(master(50))
    plans.setRigs(new Map([['a', planned(undefined, DIMMER_HEAD)]]))

    expect(plans.preview({ kind: 'rigs', rigBuffers: { a: { 1: 255, 2: 200 } } })).toEqual({
      kind: 'rigs',
      rigBuffers: { a: { 1: 128, 2: 200 } },
    })
  })

  it('blacks out the preview buffer of a rig it has no plan for', () => {
    const plans = new MasterOutputPlans(master(100, true))

    expect(plans.preview({ kind: 'rigs', rigBuffers: { a: { 1: 255, 5: 40 } } })).toEqual({
      kind: 'rigs',
      rigBuffers: { a: { 1: 0, 5: 0 } },
    })
  })
})
