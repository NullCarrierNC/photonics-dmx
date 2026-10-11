/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, screen, waitFor } from '@testing-library/react'
import { installWindowApi } from '@renderer/tests/helpers/windowApiStub'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import {
  audioListenerEnabledAtom,
  lightingPrefsAtom,
  previewRigIdAtom,
  rb3eListenerEnabledAtom,
  yargListenerEnabledAtom,
} from '../atoms'
import { cueSimulationAnswers } from '@renderer/tests/helpers/cueSimulationAnswers'
import { LIGHT } from '../../../shared/ipcChannels'

jest.mock('@renderer/hooks/useDmxPreview', () => ({
  useDmxPreview: () => ({ selectedRig: null, rigConfig: null }),
}))

jest.mock('@renderer/components/LiveDmxPreview', () => ({
  LiveLightsDmxPreview: () => null,
  DockedLightsDmxPreview: () => null,
  LiveLightsDmxChannelsPreview: () => null,
}))

import CueSimulation from './CueSimulation'

const api = installWindowApi(cueSimulationAnswers())

function renderPage(advancedModeEnabled: boolean) {
  return renderWithProviders(<CueSimulation />, {
    seed: (set) => {
      set(lightingPrefsAtom, { advancedModeEnabled })
      set(audioListenerEnabledAtom, false)
      set(rb3eListenerEnabledAtom, false)
      set(yargListenerEnabledAtom, true)
      set(previewRigIdAtom, null)
    },
  })
}

const motionStops = (): number =>
  api.invoke.mock.calls.filter(([channel]) => channel === LIGHT.STOP_MOTION_CUE_SIMULATION).length

afterEach(() => {
  cleanup()
  api.invoke.mockClear()
})

describe('Cue Simulation motion stop', () => {
  it('sends no motion stop as the page opens with Advanced Mode off', async () => {
    renderPage(false)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Simulate Beat' })).toBeVisible())
    await act(async () => {})

    expect(motionStops()).toBe(0)
  })

  it('stops the motion simulation when Advanced Mode turns off', async () => {
    const { store } = renderPage(true)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Simulate Beat' })).toBeVisible())

    act(() => store.set(lightingPrefsAtom, { advancedModeEnabled: false }))

    await waitFor(() => expect(motionStops()).toBe(1))
  })
})
