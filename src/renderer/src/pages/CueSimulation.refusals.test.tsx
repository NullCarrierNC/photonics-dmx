/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { installWindowApi, type WindowApiAnswers } from '@renderer/tests/helpers/windowApiStub'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import {
  audioListenerEnabledAtom,
  lightingPrefsAtom,
  previewRigIdAtom,
  rb3eListenerEnabledAtom,
  yargListenerEnabledAtom,
} from '../atoms'
import {
  cueSimulationAnswers,
  listingGroups,
  offeringVerse,
  storingSettings,
  verseGroup,
} from '@renderer/tests/helpers/cueSimulationAnswers'
import { LIFECYCLE, LIGHT } from '../../../shared/ipcChannels'
import type { LifecyclePhase } from '../../../shared/ipcTypes'

jest.mock('@renderer/hooks/useDmxPreview', () => ({
  useDmxPreview: () => ({ selectedRig: null, rigConfig: null }),
}))

jest.mock('@renderer/components/LiveDmxPreview', () => ({
  LiveLightsDmxPreview: () => null,
  DockedLightsDmxPreview: () => null,
  LiveLightsDmxChannelsPreview: () => null,
}))

import CueSimulation from './CueSimulation'

const REFUSAL = 'Restart the lighting controllers before simulating cues'

function answering(
  registryType: 'YARG' | 'RB3E',
  change: (answers: WindowApiAnswers) => void = () => {},
): void {
  const answers = cueSimulationAnswers()
  listingGroups(answers, [verseGroup('alpha', 'Alpha')])
  answers[LIGHT.GET_RB3_CUE_GROUPS] = () => [verseGroup('alpha', 'Alpha')]
  offeringVerse(answers)
  storingSettings(answers, {
    registryType,
    groupId: 'alpha',
    effectId: 'Verse',
    venueSize: 'NoVenue',
    bpm: 120,
    instrument: 'guitar',
  })
  change(answers)
  installWindowApi(answers)
}

function renderPage() {
  return renderWithProviders(<CueSimulation />, {
    seed: (set) => {
      set(lightingPrefsAtom, { advancedModeEnabled: true })
      set(audioListenerEnabledAtom, false)
      set(rb3eListenerEnabledAtom, false)
      set(yargListenerEnabledAtom, false)
      set(previewRigIdAtom, null)
    },
  })
}

const button = (name: string): HTMLButtonElement =>
  screen.getByRole('button', { name }) as HTMLButtonElement

beforeEach(() => answering('YARG'))

afterEach(() => cleanup())

describe('Cue Simulation refusals', () => {
  it('says why main refused Start Test Cue', async () => {
    answering('YARG', (answers) => {
      answers[LIGHT.START_TEST_EFFECT] = () => ({ success: false, error: REFUSAL })
    })
    renderPage()
    await waitFor(() => expect(button('Start Test Cue').disabled).toBe(false))

    fireEvent.click(button('Start Test Cue'))

    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL)
  })

  it('clears the refusal once a start is taken', async () => {
    let refuse = true
    answering('YARG', (answers) => {
      answers[LIGHT.START_TEST_EFFECT] = () =>
        refuse ? { success: false, error: REFUSAL } : { success: true }
    })
    renderPage()
    await waitFor(() => expect(button('Start Test Cue').disabled).toBe(false))
    fireEvent.click(button('Start Test Cue'))
    await screen.findByRole('alert')

    refuse = false
    fireEvent.click(button('Start Test Cue'))

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it.each<LifecyclePhase>(['failed', 'restarting', 'initializing'])(
    'holds every simulate button while the controllers are %s',
    async (phase) => {
      answering('YARG', (answers) => {
        answers[LIFECYCLE.GET_PHASE] = () => phase
      })
      renderPage()
      await waitFor(() => expect(screen.getByLabelText('Cue Group')).toHaveValue('alpha'))
      await act(async () => {})

      expect(button('Start Test Cue').disabled).toBe(true)
      expect(button('Simulate Beat').disabled).toBe(true)
      expect(button('Stop simulating motion cue').disabled).toBe(true)
    },
  )

  it('turns an LED back off when main refuses it', async () => {
    answering('RB3E', (answers) => {
      answers[LIGHT.SET_RB3_SIM_LED_STATE] = () => ({ success: false, error: REFUSAL })
    })
    renderPage()
    const led = await screen.findByRole('button', { name: 'Red LED 1' })
    await waitFor(() => expect(led).toBeEnabled())

    fireEvent.click(led)
    expect(led).toHaveAttribute('aria-pressed', 'true')

    await waitFor(() => expect(led).toHaveAttribute('aria-pressed', 'false'))
  })

  it('keeps an LED main took', async () => {
    answering('RB3E', (answers) => {
      answers[LIGHT.SET_RB3_SIM_LED_STATE] = () => ({ success: true })
    })
    renderPage()
    const led = await screen.findByRole('button', { name: 'Red LED 1' })
    await waitFor(() => expect(led).toBeEnabled())

    fireEvent.click(led)
    await act(async () => {})

    expect(led).toHaveAttribute('aria-pressed', 'true')
  })

  it('holds the LEDs while the controllers are not running', async () => {
    answering('RB3E', (answers) => {
      answers[LIFECYCLE.GET_PHASE] = () => 'failed'
    })
    renderPage()
    const led = await screen.findByRole('button', { name: 'Red LED 1' })
    await act(async () => {})

    expect(led).toBeDisabled()
  })
})
