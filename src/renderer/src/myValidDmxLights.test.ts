import { describe, expect, it } from '@jest/globals'
import { createStore } from 'jotai'
import { myDmxLightsAtom, myValidDmxLightsAtom } from './atoms'
import {
  FixtureTypes,
  type DmxFixture,
  type ExtraChannel,
  type RgbDmxChannels,
  type RgbFixture,
} from '../../photonics-dmx/types'

function fixture(
  name: string,
  channels: RgbDmxChannels,
  extraChannels?: ExtraChannel[],
): RgbFixture {
  return {
    id: name,
    position: 0,
    fixture: FixtureTypes.RGB,
    label: name,
    name,
    isStrobeEnabled: false,
    channels,
    ...(extraChannels ? { extraChannels } : {}),
  }
}

const RGB = { masterDimmer: 1, red: 2, green: 3, blue: 4 }

describe('myValidDmxLightsAtom with extra channels', () => {
  it('includes a light with an extra channel at 0', () => {
    const store = createStore()
    store.set(myDmxLightsAtom, [fixture('with-unused', RGB, [{ type: 'amber', channel: 0 }])])
    expect(store.get(myValidDmxLightsAtom).map((l) => l.name)).toEqual(['with-unused'])
  })

  it('includes a light whose fixed extra has a value of 0 but a valid channel number', () => {
    const store = createStore()
    store.set(myDmxLightsAtom, [
      fixture('with-fixed', RGB, [{ type: 'fixed', channel: 5, value: 0 }]),
    ])
    expect(store.get(myValidDmxLightsAtom).map((l) => l.name)).toEqual(['with-fixed'])
  })

  it('includes a light with all channels assigned', () => {
    const store = createStore()
    store.set(myDmxLightsAtom, [fixture('ok', RGB, [{ type: 'amber', channel: 5 }])])
    expect(store.get(myValidDmxLightsAtom).map((l) => l.name)).toEqual(['ok'])
  })
})

describe('myValidDmxLightsAtom', () => {
  it('includes a light with a base channel at 0', () => {
    const store = createStore()
    store.set(myDmxLightsAtom, [fixture('no-green', { ...RGB, green: 0 })])
    expect(store.get(myValidDmxLightsAtom).map((l) => l.name)).toEqual(['no-green'])
  })

  it('excludes a light with no master dimmer', () => {
    const store = createStore()
    store.set(myDmxLightsAtom, [fixture('no-master', { ...RGB, masterDimmer: 0 })])
    expect(store.get(myValidDmxLightsAtom)).toHaveLength(0)
  })

  it('excludes a template without an id', () => {
    const store = createStore()
    store.set(myDmxLightsAtom, [{ ...fixture('unsaved', RGB), id: null }, fixture('saved', RGB)])
    expect(store.get(myValidDmxLightsAtom).map((l) => l.name)).toEqual(['saved'])
  })
})

describe('myValidDmxLightsAtom with a custom light', () => {
  const custom = (name: string, extraChannels?: ExtraChannel[]): DmxFixture => ({
    id: name,
    position: 0,
    fixture: FixtureTypes.CUSTOM,
    label: name,
    name,
    isStrobeEnabled: false,
    channels: {},
    ...(extraChannels ? { extraChannels } : {}),
  })

  it('includes one whose first channel has a number', () => {
    const store = createStore()
    store.set(myDmxLightsAtom, [custom('placed', [{ type: 'red', channel: 1 }])])
    expect(store.get(myValidDmxLightsAtom).map((l) => l.name)).toEqual(['placed'])
  })

  it('excludes one with no channels, or whose first channel is at 0', () => {
    const store = createStore()
    store.set(myDmxLightsAtom, [custom('empty'), custom('no-first', [{ type: 'red', channel: 0 }])])
    expect(store.get(myValidDmxLightsAtom)).toHaveLength(0)
  })
})
