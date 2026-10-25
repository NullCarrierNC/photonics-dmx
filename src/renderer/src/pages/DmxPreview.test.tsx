/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import { dmxRigsAtom, lightingPrefsAtom } from '../atoms'
import { ConfigStrobeType, type DmxRig } from '../../../photonics-dmx/types'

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
jest.mock('@renderer/hooks/useDmxPreview', () => ({
  useDmxPreview: () => ({ selectedRig: null, rigConfig: null, status: 'none' }),
}))
jest.mock('@renderer/components/LiveDmxPreview', () => ({
  DockedLightsDmxPreview: () => null,
  LiveLightsDmxChannelsPreview: () => null,
}))
jest.mock('@renderer/components/CuePreview', () => ({ __esModule: true, default: () => null }))

import DmxPreview from './DmxPreview'

const rig = (id: string, active: boolean): DmxRig => ({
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
})

function renderPage(rigs: DmxRig[], allowMultipleActiveRigs: boolean, advancedModeEnabled = false) {
  return renderWithProviders(<DmxPreview />, {
    seed: (set) => {
      set(lightingPrefsAtom, { advancedModeEnabled, allowMultipleActiveRigs })
      set(dmxRigsAtom, rigs)
    },
  })
}

describe('DmxPreview without Advanced Mode', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('offers the active rig picker, which makes the chosen rig active', async () => {
    const stage = rig('stage', false)
    jest.mocked(ipcApi.getDmxRig).mockResolvedValue(stage)
    renderPage([stage], false)

    expect(screen.getByText('Active DMX Rig:')).toBeTruthy()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'stage' } })

    await waitFor(() => expect(ipcApi.saveDmxRig).toHaveBeenCalledWith({ ...stage, active: true }))
  })

  it('makes the rig main holds active, with the calibration main saved', async () => {
    const cached = rig('stage', false)
    const stored: DmxRig = { ...cached, config: { ...cached.config, numLights: 2 } }
    jest.mocked(ipcApi.getDmxRig).mockResolvedValue(stored)
    renderPage([cached], false)

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'stage' } })

    await waitFor(() => expect(ipcApi.saveDmxRig).toHaveBeenCalledTimes(1))
    expect(ipcApi.getDmxRig).toHaveBeenCalledWith('stage')
    expect(ipcApi.saveDmxRig).toHaveBeenCalledWith({ ...stored, active: true })
  })

  it('says so and writes nothing when the chosen rig is gone from main', async () => {
    jest.mocked(ipcApi.getDmxRig).mockResolvedValue(undefined)
    renderPage([rig('stage', false)], false)

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'stage' } })

    expect((await screen.findByRole('alert')).textContent).toBe(
      'Could not make stage rig the active rig. It is not saved.',
    )
    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
  })

  it('names the picker on this page while no rig is active', () => {
    renderPage([rig('stage', false)], false)

    expect(screen.getByRole('combobox')).toBeTruthy()
    expect(
      screen.getByText('No rig is active. Choose one with Active DMX Rig on DMX Preview.'),
    ).toBeTruthy()
  })

  it('names Advanced Mode then Active Rigs while several rigs may be active and none is', () => {
    renderPage([rig('stage', false)], true)

    expect(screen.queryByRole('combobox')).toBeNull()
    expect(
      screen.getByText(
        'No rig is active. Turn on Advanced Mode on the Advanced tab of Preferences, then make one active under Active Rigs.',
      ),
    ).toBeTruthy()
  })

  it('shows no preview picker while several rigs may be active', () => {
    renderPage([rig('stage', true), rig('club', true)], true)

    expect(screen.queryByRole('combobox')).toBeNull()
  })
})

describe('DmxPreview in Advanced Mode', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('names the picker and Active Rigs while one rig may be active and none is', () => {
    renderPage([rig('stage', false)], false, true)

    expect(
      screen.getByText(
        'No rig is active. Choose one with Active DMX Rig on DMX Preview, or under Active Rigs in Preferences.',
      ),
    ).toBeTruthy()
  })

  it('names Active Rigs alone while several rigs may be active and none is', () => {
    renderPage([rig('stage', false)], true, true)

    expect(screen.queryByRole('combobox')).toBeNull()
    expect(
      screen.getByText('No rig is active. Make one active under Active Rigs in Preferences.'),
    ).toBeTruthy()
  })
})
