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
  type DmxLight,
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
// The form is one button that lowers the dedicated strobe count by one.
jest.mock('./LightsLayout/LightsLayoutForm', () => ({
  __esModule: true,
  default: (props: {
    dedicatedStrobeCount: number
    setDedicatedStrobeCount: (count: number) => void
  }) => (
    <button
      type="button"
      onClick={() => props.setDedicatedStrobeCount(props.dedicatedStrobeCount - 1)}>
      {`strobes-${props.dedicatedStrobeCount}`}
    </button>
  ),
}))
// The canvas reports the lights the editor holds.
const canvasLights: DmxLight[][] = []
jest.mock('./LightsLayout/LightsLayoutCanvas', () => ({
  __esModule: true,
  default: (props: { allPrimaryLights: DmxLight[] }) => {
    canvasLights.push(props.allPrimaryLights)
    return null
  },
}))

// Imported after the mocks are set up.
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

const strobeRig: DmxRig = {
  id: 'S',
  name: 'Rig S',
  active: true,
  config: {
    numLights: 1,
    lightLayout: { id: 'front', label: 'Front only' },
    strobeType: ConfigStrobeType.Dedicated,
    frontLights: [light('l1', 'front', 1, 1)],
    backLights: [],
    strobeLights: [light('s1', 'strobe', 2, 101), light('s2', 'strobe', 3, 201)],
  },
}

// A fresh copy of the rig, as an IPC answer is.
const answered = (): DmxRig => ({ ...strobeRig, config: { ...strobeRig.config } })

const strobesOf = (lights: DmxLight[]) =>
  lights
    .filter((held) => held.group === 'strobe')
    .map((held) => ({ id: held.id, position: held.position, channels: held.channels }))

let lastSavedRig: DmxRig | null = null

beforeEach(() => {
  canvasLights.length = 0
  lastSavedRig = null
  resetIpcApiMock()
  jest.mocked(ipcApi.getDmxRigs).mockImplementation(async () => [answered()])
  jest.mocked(ipcApi.getDmxRig).mockImplementation(async () => answered())
  jest.mocked(ipcApi.saveDmxRig).mockImplementation(async (rig: DmxRig) => {
    lastSavedRig = rig
    return { success: true }
  })
})

afterEach(() => cleanup())

function renderPage() {
  return renderWithProviders(<LightsLayout />, {
    seed: (set) => {
      set(activeRigIdAtom, strobeRig.id)
      set(dmxRigsAtom, [strobeRig])
      set(activeDmxLightsConfigAtom, strobeRig.config)
      set(myDmxLightsAtom, [fixture])
      set(lightingPrefsAtom, {})
    },
  }).store
}

describe('LightsLayout dedicated strobe count', () => {
  it('shows the strobes the config holds while the rig read is unanswered', async () => {
    jest.mocked(ipcApi.getDmxRig).mockReturnValue(new Promise(() => {}))
    renderPage()
    await screen.findByText('strobes-2')
    await act(async () => {})

    const strobeIdsShown = new Set(
      canvasLights.flatMap((lights) => strobesOf(lights).map((s) => s.id)),
    )
    expect([...strobeIdsShown]).toEqual(['s1', 's2'])
    expect(strobesOf(canvasLights[canvasLights.length - 1])).toEqual(
      strobesOf(strobeRig.config.strobeLights),
    )
  })

  it('keeps strobe 1 and its channels when the count drops to one', async () => {
    renderPage()
    await waitFor(() => expect(ipcApi.getDmxRig).toHaveBeenCalled())
    await act(async () => {})
    fireEvent.click(screen.getByText('strobes-2'))
    await screen.findByText('strobes-1')
    await act(async () => {
      fireEvent.click(screen.getByText('Save Changes'))
    })
    await waitFor(() => expect(lastSavedRig).not.toBeNull())

    expect(
      lastSavedRig!.config.strobeLights.map((held) => ({
        position: held.position,
        channels: held.channels,
      })),
    ).toEqual([{ position: 2, channels: strobeRig.config.strobeLights[0].channels }])
  })

  it('keeps an edit made before the rig read answers with the config already shown', async () => {
    let answerRead!: () => void
    jest.mocked(ipcApi.getDmxRig).mockImplementation(
      () =>
        new Promise((resolve) => {
          answerRead = () => resolve(answered())
        }),
    )
    renderPage()
    fireEvent.click(await screen.findByText('strobes-2'))
    await screen.findByText('strobes-1')

    await act(async () => answerRead())

    expect(screen.getByText('strobes-1')).toBeTruthy()
  })
})
