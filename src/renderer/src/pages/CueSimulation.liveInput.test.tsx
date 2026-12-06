/** @jest-environment jsdom */
import { describe, expect, it, jest, afterEach } from '@jest/globals'
import { screen, cleanup, waitFor } from '@testing-library/react'
import { installWindowApi } from '@renderer/tests/helpers/windowApiStub'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import {
  audioListenerEnabledAtom,
  lightingPrefsAtom,
  liveInputAtom,
  previewRigIdAtom,
} from '../atoms'
import type { LiveInput } from '../../../shared/liveInput'
import {
  cueSimulationAnswers,
  listingGroups,
  offeringVerse,
  storingSettings,
  verseGroup,
} from '@renderer/tests/helpers/cueSimulationAnswers'

const answers = cueSimulationAnswers()
listingGroups(answers, [verseGroup('alpha', 'Alpha')])
offeringVerse(answers)
storingSettings(answers, {
  registryType: 'YARG',
  groupId: 'alpha',
  effectId: 'Verse',
  venueSize: 'NoVenue',
  bpm: 120,
  instrument: 'guitar',
})
installWindowApi(answers)

jest.mock('@renderer/hooks/useDmxPreview', () => ({
  useDmxPreview: () => ({ selectedRig: null, rigConfig: null }),
}))

jest.mock('@renderer/components/LiveDmxPreview', () => ({
  LiveLightsDmxPreview: () => null,
  DockedLightsDmxPreview: () => null,
  LiveLightsDmxChannelsPreview: () => null,
}))

import CueSimulation from './CueSimulation'

function renderWithLive(live: LiveInput | null) {
  return renderWithProviders(<CueSimulation />, {
    seed: (set) => {
      set(lightingPrefsAtom, { advancedModeEnabled: true })
      set(audioListenerEnabledAtom, false)
      set(liveInputAtom, live)
      set(previewRigIdAtom, null)
    },
  })
}

const startButton = (): HTMLButtonElement =>
  screen.getByRole('button', { name: 'Start Test Cue' }) as HTMLButtonElement

describe('Cue Simulation while a live input owns the lights', () => {
  afterEach(() => {
    cleanup()
  })

  it('offers the simulate buttons with no live input', async () => {
    renderWithLive(null)

    await waitFor(() => expect(startButton().disabled).toBe(false))
    expect(screen.queryByText(/owns the lights/)).toBeNull()
  })

  it.each<LiveInput>(['YARG', 'RB3E'])(
    'holds every simulate button while %s runs',
    async (listener) => {
      renderWithLive(listener)

      await screen.findByText(
        `${listener} is enabled and owns the lights. Disable ${listener} to simulate cues.`,
      )
      await waitFor(() => expect(screen.getByLabelText('Cue Group')).toHaveValue('alpha'))
      expect(startButton().disabled).toBe(true)
      expect(
        (screen.getByRole('button', { name: 'Simulate Beat' }) as HTMLButtonElement).disabled,
      ).toBe(true)
      const stopMotion = screen.getByRole('button', { name: 'Stop simulating motion cue' })
      expect((stopMotion as HTMLButtonElement).disabled).toBe(true)
    },
  )
})
