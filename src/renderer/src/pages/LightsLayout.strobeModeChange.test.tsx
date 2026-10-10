/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { randomUUID as nodeRandomUUID } from 'node:crypto'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import {
  activeDmxLightsConfigAtom,
  activeRigIdAtom,
  dmxRigsAtom,
  lightingPrefsAtom,
  myDmxLightsAtom,
} from '../atoms'
import {
  ConfigStrobeType,
  FixtureTypes,
  type DmxFixture,
  type DmxRig,
  type RgbLight,
} from '../../../photonics-dmx/types'

if (typeof (globalThis.crypto as Crypto | undefined)?.randomUUID !== 'function') {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { ...(globalThis.crypto ?? {}), randomUUID: nodeRandomUUID },
  })
}

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)
jest.mock('../components/LightLayoutPreview', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/Toast', () => ({ __esModule: true, default: () => null }))
jest.mock('./LightsLayout/LightsLayoutIntro', () => ({ __esModule: true, default: () => null }))
jest.mock('./LightsLayout/LightsLayoutRigSection', () => ({
  __esModule: true,
  default: () => null,
}))
// The form is two buttons: leave Dedicated strobe mode, and add one light.
jest.mock('./LightsLayout/LightsLayoutForm', () => ({
  __esModule: true,
  default: (props: {
    selectedCount: number | null
    setSelectedCount: (count: number) => void
    setSelectedStrobe: (strobe: ConfigStrobeType) => void
  }) => (
    <>
      <button type="button" onClick={() => props.setSelectedStrobe(ConfigStrobeType.None)}>
        strobe-none
      </button>
      <button type="button" onClick={() => props.setSelectedCount((props.selectedCount ?? 0) + 1)}>
        add-light
      </button>
    </>
  ),
}))
// The canvas shows the shared channels it is told about.
jest.mock('./LightsLayout/LightsLayoutCanvas', () => ({
  __esModule: true,
  default: (props: { sharedRigChannels: number[] }) => (
    <p>{`shared:${props.sharedRigChannels.join(',')}`}</p>
  ),
}))

import LightsLayout from './LightsLayout'

const fixture: DmxFixture = {
  id: 'f1',
  position: 0,
  fixture: FixtureTypes.RGB,
  label: 'PAR',
  name: 'PAR',
  isStrobeEnabled: false,
  group: '',
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
  universe: 0,
}

function light(id: string, group: 'front' | 'strobe', position: number, base: number): RgbLight {
  return {
    id,
    fixtureId: 'f1',
    position,
    fixture: FixtureTypes.RGB,
    label: 'PAR',
    name: 'PAR',
    isStrobeEnabled: group === 'strobe',
    group,
    channels: { masterDimmer: base, red: base + 1, green: base + 2, blue: base + 3 },
    universe: 0,
    mount: 'floor',
  }
}

function dedicatedRig(strobeBase: number): DmxRig {
  return {
    id: 'S',
    name: 'Rig S',
    active: true,
    config: {
      numLights: 1,
      lightLayout: { id: 'front', label: 'Front only' },
      strobeType: ConfigStrobeType.Dedicated,
      frontLights: [light('l1', 'front', 1, 1)],
      backLights: [],
      strobeLights: [light('s1', 'strobe', 2, strobeBase)],
    },
  }
}

let lastSavedRig: DmxRig | null = null

beforeEach(() => {
  lastSavedRig = null
  resetIpcApiMock()
  jest.mocked(ipcApi.saveDmxRig).mockImplementation(async (rig: DmxRig) => {
    lastSavedRig = rig
    return { success: true }
  })
})

afterEach(() => cleanup())

async function renderLoaded(rig: DmxRig) {
  jest.mocked(ipcApi.getDmxRigs).mockImplementation(async () => [rig])
  jest.mocked(ipcApi.getDmxRig).mockImplementation(async () => rig)
  renderWithProviders(<LightsLayout />, {
    seed: (set) => {
      set(activeRigIdAtom, rig.id)
      set(dmxRigsAtom, [rig])
      set(activeDmxLightsConfigAtom, rig.config)
      set(myDmxLightsAtom, [fixture])
      set(lightingPrefsAtom, {})
    },
  })
  await waitFor(() => expect(ipcApi.getDmxRig).toHaveBeenCalled())
  await act(async () => {})
}

describe('LightsLayout after leaving Dedicated strobe mode', () => {
  it('stops warning about channels the dropped strobe row shared', async () => {
    await renderLoaded(dedicatedRig(1))
    expect(screen.getByText('shared:1,2,3,4')).toBeInTheDocument()

    fireEvent.click(screen.getByText('strobe-none'))

    expect(await screen.findByText('shared:')).toBeInTheDocument()
  })

  it('places a new light clear of the saved lights only', async () => {
    await renderLoaded(dedicatedRig(101))

    fireEvent.click(screen.getByText('strobe-none'))
    fireEvent.click(screen.getByText('add-light'))
    await act(async () => {
      fireEvent.click(screen.getByText('Save Changes'))
    })
    await waitFor(() => expect(lastSavedRig).not.toBeNull())

    expect(lastSavedRig!.config.frontLights.map((held) => held.channels.masterDimmer)).toEqual([
      1, 11,
    ])
    expect(lastSavedRig!.config.strobeLights).toEqual([])
  })
})
