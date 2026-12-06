/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import {
  dmxRigsAtom,
  dmxRigsLoadFailedAtom,
  dmxRigsLoadedAtom,
  lightingPrefsAtom,
  previewRigIdAtom,
} from '../atoms'
import { usePreviewRigPicker } from '../hooks/usePreviewRigPicker'
import { ConfigStrobeType, type DmxRig } from '../../../photonics-dmx/types'
import DmxRigSelector from './DmxRigSelector'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)
jest.mock(
  '../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

function rig(id: string, active: boolean): DmxRig {
  return {
    id,
    name: `${id} rig`,
    active,
    config: {
      numLights: 0,
      lightLayout: { id: 'front', label: 'Front' },
      strobeType: ConfigStrobeType.None,
      frontLights: [],
      backLights: [],
      strobeLights: [],
    },
  }
}

function Picker() {
  return <DmxRigSelector {...usePreviewRigPicker()} />
}

function renderPicker(
  rigs: DmxRig[],
  allowMultipleActiveRigs: boolean,
  { loaded = true, failed = false }: { loaded?: boolean; failed?: boolean } = {},
) {
  jest.mocked(ipcApi.getActiveRigs).mockResolvedValue(rigs.filter((r) => r.active))
  jest.mocked(ipcApi.getDmxRig).mockImplementation(async (id) => rigs.find((r) => r.id === id))
  return renderWithProviders(<Picker />, {
    seed: (set) => {
      set(lightingPrefsAtom, { allowMultipleActiveRigs })
      set(dmxRigsAtom, rigs)
      set(dmxRigsLoadedAtom, loaded)
      set(dmxRigsLoadFailedAtom, failed)
      set(previewRigIdAtom, rigs.find((r) => r.active)?.id ?? null)
    },
  })
}

const NO_RIGS = 'No rigs configured. Create a rig in DMX Setup to see DMX preview.'

const picker = () => screen.getByRole('combobox') as HTMLSelectElement
const optionNames = () => Array.from(picker().options).map((o) => o.textContent)

describe('DmxRigSelector with one active rig allowed', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('lists every rig and shows the active one', () => {
    renderPicker([rig('stage', true), rig('club', false)], false)

    expect(screen.getByText('Active DMX Rig:')).toBeTruthy()
    expect(optionNames()).toEqual(['stage rig', 'club rig'])
    expect(picker().value).toBe('stage')
  })

  it('makes the chosen rig the active rig and previews it', async () => {
    const club = rig('club', false)
    const { store } = renderPicker([rig('stage', true), club], false)

    fireEvent.change(picker(), { target: { value: 'club' } })

    await waitFor(() => expect(picker().value).toBe('club'))
    expect(ipcApi.saveDmxRig).toHaveBeenCalledWith({ ...club, active: true })
    expect(store.get(previewRigIdAtom)).toBe('club')
    expect(store.get(dmxRigsAtom).map((r) => r.active)).toEqual([false, true])
  })

  it('keeps the active rig and says why when main refuses the switch', async () => {
    jest.mocked(ipcApi.saveDmxRig).mockResolvedValue({ success: false, error: 'Disk full' })
    renderPicker([rig('stage', true), rig('club', false)], false)

    fireEvent.change(picker(), { target: { value: 'club' } })

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Could not make club rig the active rig. Disk full',
    )
    expect(picker().value).toBe('stage')
  })

  it('offers a prompt while no rig is active, so the first rig can be chosen', async () => {
    renderPicker([rig('stage', false), rig('club', false)], false)

    expect(optionNames()).toEqual(['Choose a rig', 'stage rig', 'club rig'])
    fireEvent.change(picker(), { target: { value: 'stage' } })

    await waitFor(() => expect(ipcApi.saveDmxRig).toHaveBeenCalled())
  })

  it('says there are no rigs once the rig list has loaded empty', () => {
    renderPicker([], false)

    expect(screen.getByText(NO_RIGS)).toBeTruthy()
  })

  it('shows a loading line until the rig list has loaded', () => {
    renderPicker([], false, { loaded: false })

    expect(screen.getByText('Loading the rigs…')).toBeTruthy()
    expect(screen.queryByText(NO_RIGS)).toBeNull()
  })

  it('says the rig list could not be read', () => {
    renderPicker([], false, { loaded: false, failed: true })

    expect(screen.getByText('Could not load the rigs.')).toBeTruthy()
    expect(screen.queryByText(NO_RIGS)).toBeNull()
  })
})

describe('DmxRigSelector with several active rigs allowed', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('switches the preview between the active rigs without changing them', async () => {
    const { store } = renderPicker(
      [rig('stage', true), rig('club', true), rig('spare', false)],
      true,
    )
    await waitFor(() => expect(optionNames()).toEqual(['stage rig', 'club rig']))

    fireEvent.change(picker(), { target: { value: 'club' } })

    expect(screen.getByText('Preview DMX Rig:')).toBeTruthy()
    expect(store.get(previewRigIdAtom)).toBe('club')
    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
  })
})
