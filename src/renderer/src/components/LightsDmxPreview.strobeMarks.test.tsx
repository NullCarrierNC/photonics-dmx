/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { cleanup, render, screen } from '@testing-library/react'
import {
  ConfigStrobeType,
  FixtureTypes,
  type DmxLight,
  type LightingConfiguration,
  type RgbDmxChannels,
} from '../../../photonics-dmx/types'

// The 3D preview pulls in THREE and a WebGL canvas, neither of which jsdom provides. The 2D path
// under test never renders it.
jest.mock('./LightsDmxPreview3D', () => ({
  __esModule: true,
  default: () => null,
}))

import LightsDmxPreview from './LightsDmxPreview'
import { previewStrobeLights } from './previewStrobeLights'

afterEach(() => cleanup())

function par(id: string, position: number, isStrobeEnabled: boolean, channels: RgbDmxChannels) {
  const light: DmxLight = {
    id,
    fixtureId: 't1',
    position,
    fixture: FixtureTypes.RGB,
    label: id,
    name: id,
    isStrobeEnabled,
    group: 'front',
    universe: 1,
    mount: 'floor',
    channels,
  }
  return light
}

const CHANNEL_PAR = par('channel-par', 1, true, {
  masterDimmer: 1,
  red: 2,
  green: 3,
  blue: 4,
  strobeChannel: 5,
})
const RGB_PAR = par('rgb-par', 2, true, { masterDimmer: 11, red: 12, green: 13, blue: 14 })
const PLAIN_PAR = par('plain-par', 3, false, { masterDimmer: 21, red: 22, green: 23, blue: 24 })
/** A physical strobe fixture whose stored "Use as strobe" is off. */
const PHYSICAL: DmxLight = {
  id: 'physical-strobe',
  fixtureId: 't2',
  position: 4,
  fixture: FixtureTypes.STROBE,
  label: 'physical-strobe',
  name: 'physical-strobe',
  isStrobeEnabled: false,
  group: 'front',
  universe: 1,
  mount: 'floor',
  channels: { masterDimmer: 31, strobeChannel: 32 },
}
const PARS = [CHANNEL_PAR, RGB_PAR, PLAIN_PAR]

/** The config the lights editor saves. Only Dedicated mode keeps a strobe row. */
function savedConfig(strobeType: ConfigStrobeType): LightingConfiguration {
  const front =
    strobeType === ConfigStrobeType.Dedicated ? PARS : [...PARS, { ...PHYSICAL, group: 'front' }]
  return {
    numLights: front.length,
    lightLayout: { id: 'two-rows', label: 'Two Rows on Stage' },
    strobeType,
    frontLights: front,
    backLights: [],
    strobeLights: {
      [ConfigStrobeType.None]: [],
      [ConfigStrobeType.Dedicated]: [{ ...PHYSICAL, group: 'strobe' }],
      [ConfigStrobeType.AllCapable]: front.filter((light) => light.isStrobeEnabled),
    }[strobeType],
  }
}

const strobeMarks = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-strobe-light]')].map(
    (mark) => mark.getAttribute('data-strobe-light') ?? '',
  )

const STROBING: Array<[ConfigStrobeType, string[]]> = [
  [ConfigStrobeType.None, []],
  [ConfigStrobeType.Dedicated, ['physical-strobe']],
  [ConfigStrobeType.AllCapable, ['channel-par', 'rgb-par', 'physical-strobe']],
]

describe('the 2D preview strobe marks', () => {
  it.each(STROBING)('mark exactly the lights that strobe on a %s rig', (strobeType, strobing) => {
    const { container } = render(
      <LightsDmxPreview lightingConfig={savedConfig(strobeType)} dmxValues={{}} />,
    )
    expect(screen.queryAllByText('Strobe')).toHaveLength(strobing.length)
    expect(strobeMarks(container).sort()).toEqual([...strobing].sort())
  })
})

describe('the strobe lights the 3D preview marks', () => {
  it.each(STROBING)('are exactly the lights that strobe on a %s rig', (strobeType, strobing) => {
    const marked = previewStrobeLights(savedConfig(strobeType))
    expect([...marked.ids].sort()).toEqual([...strobing].sort())
    expect(marked.strobeRow.map((light) => light.id)).toEqual(
      strobeType === ConfigStrobeType.Dedicated ? ['physical-strobe'] : [],
    )
  })
})

describe('a Dedicated rig with any light in its strobe row', () => {
  const rowPar: DmxLight = {
    ...par('row-par', 5, false, { masterDimmer: 61, red: 62, green: 63, blue: 64 }),
    group: 'strobe',
  }
  const rowHead: DmxLight = {
    id: 'row-head',
    fixtureId: 't3',
    position: 6,
    fixture: FixtureTypes.RGBMH,
    label: 'row-head',
    name: 'row-head',
    isStrobeEnabled: false,
    group: 'strobe',
    universe: 1,
    mount: 'floor',
    channels: { masterDimmer: 71, red: 72, green: 73, blue: 74, pan: 75, tilt: 76 },
  }
  const config: LightingConfiguration = {
    ...savedConfig(ConfigStrobeType.Dedicated),
    strobeLights: [rowPar, rowHead],
  }
  const bar = (container: HTMLElement, id: string): HTMLElement | null =>
    container.querySelector(`[data-strobe-light="${id}"]`)

  it('marks every strobe-row light as a strobe and leaves the marked front pars plain', () => {
    const { container } = render(<LightsDmxPreview lightingConfig={config} dmxValues={{}} />)
    expect(strobeMarks(container).sort()).toEqual(['row-head', 'row-par'])
    expect(previewStrobeLights(config).strobeRow.map((light) => light.id)).toEqual([
      'row-par',
      'row-head',
    ])
  })

  it('draws a strobe-row light dark between flashes and in the cue colour on a flash', () => {
    const dark = render(<LightsDmxPreview lightingConfig={config} dmxValues={{}} />)
    expect(bar(dark.container, 'row-head')?.style.backgroundColor).toBe('rgb(0, 0, 0)')
    cleanup()
    const flash = { 61: 255, 62: 255, 63: 255, 64: 255, 71: 255, 72: 255, 73: 255, 74: 255 }
    const lit = render(<LightsDmxPreview lightingConfig={config} dmxValues={flash} />)
    expect(bar(lit.container, 'row-head')?.style.backgroundColor).toBe('rgb(255, 255, 255)')
    expect(bar(lit.container, 'row-par')?.style.backgroundColor).toBe('rgb(255, 255, 255)')
  })
})
