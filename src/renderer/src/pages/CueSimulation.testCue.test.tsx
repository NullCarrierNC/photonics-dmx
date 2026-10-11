/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { installWindowApi, type WindowApiAnswers } from '@renderer/tests/helpers/windowApiStub'
import { emitIpc } from '@renderer/tests/helpers/ipcListenerStub'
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
import { CONFIG, LIGHT, RENDERER_RECEIVE } from '../../../shared/ipcChannels'

jest.mock(
  '../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

jest.mock('@renderer/hooks/useDmxPreview', () => ({
  useDmxPreview: () => ({ selectedRig: null, rigConfig: null }),
}))

jest.mock('@renderer/components/LiveDmxPreview', () => ({
  LiveLightsDmxPreview: () => null,
  DockedLightsDmxPreview: () => null,
  LiveLightsDmxChannelsPreview: () => null,
}))

import CueSimulation from './CueSimulation'

/**
 * Main's side of the test cue: whether one runs, how many stops it took, and how it answers the
 * next start.
 */
type TestCueState = { running: boolean; stops: number; nextStart: 'run' | 'refuse' | 'throw' }

function answering(registryType: 'YARG' | 'RB3E'): TestCueState {
  const state: TestCueState = { running: false, stops: 0, nextStart: 'run' }
  const answers: WindowApiAnswers = cueSimulationAnswers()
  const groups = [verseGroup('alpha', 'Alpha'), verseGroup('beta', 'Beta')]
  listingGroups(answers, groups)
  answers[LIGHT.GET_RB3_CUE_GROUPS] = () => groups
  answers[CONFIG.GET_ENABLED_RB3_CUE_GROUPS] = () => groups.map((group) => group.id)
  offeringVerse(answers)
  answers[LIGHT.GET_AVAILABLE_RB3_CUES] = answers[LIGHT.GET_AVAILABLE_CUES]
  storingSettings(answers, {
    registryType,
    groupId: 'alpha',
    effectId: 'Verse',
    venueSize: 'NoVenue',
    bpm: 120,
    instrument: 'guitar',
  })
  const start = (): { success: true } | { success: false; error: string } => {
    if (state.nextStart === 'throw') throw new Error('window closed')
    if (state.nextStart === 'refuse') return { success: false, error: 'No active chains' }
    state.running = true
    return { success: true }
  }
  answers[LIGHT.START_TEST_EFFECT] = start
  answers[LIGHT.START_RB3_TEST_EFFECT] = start
  answers[LIGHT.STOP_TEST_EFFECT] = () => {
    state.running = false
    state.stops += 1
    return true
  }
  answers[LIGHT.SET_RB3_SIM_LED_STATE] = () => ({ success: true })
  answers[LIGHT.SIMULATE_BEAT] = (context) => {
    if (context?.effectId) state.running = true
    return true
  }
  installWindowApi(answers)
  return state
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

const button = (name: string): HTMLElement => screen.getByRole('button', { name })

async function startTestCue(main: TestCueState): Promise<void> {
  await waitFor(() => expect(button('Start Test Cue')).toBeEnabled())
  await act(async () => {
    fireEvent.click(button('Start Test Cue'))
  })
  await waitFor(() => expect(main.running).toBe(true))
}

afterEach(() => cleanup())

describe('Cue Simulation test cue', () => {
  it('stops the running test cue when the group changes, and keeps Stop on offer', async () => {
    const main = answering('YARG')
    renderPage()
    await startTestCue(main)

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Cue Group'), { target: { value: 'beta' } })
    })

    await waitFor(() => expect(main.running).toBe(false))
    expect(button('Stop Test Cue')).toBeEnabled()
    expect(button('Start Test Cue')).toBeDisabled()
  })

  it('stops the running test cue when the game type changes', async () => {
    const main = answering('YARG')
    renderPage()
    await startTestCue(main)

    await act(async () => {
      fireEvent.change(screen.getByDisplayValue('YARG'), { target: { value: 'RB3E' } })
    })

    await waitFor(() => expect(main.running).toBe(false))
  })

  it('stops a cue Simulate Beat dispatched when the group changes', async () => {
    const main = answering('YARG')
    renderPage()
    await waitFor(() => expect(button('Simulate Beat')).toBeEnabled())
    await act(async () => {
      fireEvent.click(button('Simulate Beat'))
    })
    await waitFor(() => expect(main.running).toBe(true))

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Cue Group'), { target: { value: 'beta' } })
    })

    await waitFor(() => expect(main.running).toBe(false))
  })

  it('stops a cue Simulate Beat dispatched when the game type changes', async () => {
    const main = answering('YARG')
    renderPage()
    await waitFor(() => expect(button('Simulate Beat')).toBeEnabled())
    await act(async () => {
      fireEvent.click(button('Simulate Beat'))
    })
    await waitFor(() => expect(main.running).toBe(true))

    await act(async () => {
      fireEvent.change(screen.getByDisplayValue('YARG'), { target: { value: 'RB3E' } })
    })

    await waitFor(() => expect(main.running).toBe(false))
  })

  it.each([
    ['main refuses', 'refuse'],
    ['fails to reach main', 'throw'],
  ] as const)(
    'leaves main alone on a group change after a Start that %s',
    async (_label, answer) => {
      const main = answering('YARG')
      main.nextStart = answer
      renderPage()
      await waitFor(() => expect(button('Start Test Cue')).toBeEnabled())
      await act(async () => {
        fireEvent.click(button('Start Test Cue'))
      })

      await act(async () => {
        fireEvent.change(screen.getByLabelText('Cue Group'), { target: { value: 'beta' } })
      })

      expect(main.stops).toBe(0)
    },
  )

  it('stops the running test cue on a group change after a later start is refused', async () => {
    const main = answering('YARG')
    renderPage()
    await startTestCue(main)
    main.nextStart = 'refuse'
    await act(async () => {
      fireEvent.click(button('Start Test Cue'))
    })

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Cue Group'), { target: { value: 'beta' } })
    })

    await waitFor(() => expect(main.running).toBe(false))
  })

  it('leaves main alone on a group change with no test cue running', async () => {
    const main = answering('YARG')
    renderPage()
    await waitFor(() => expect(button('Start Test Cue')).toBeEnabled())

    await act(async () => {
      fireEvent.change(screen.getByLabelText('Cue Group'), { target: { value: 'beta' } })
    })

    expect(main.stops).toBe(0)
  })

  it('shows the LEDs dark after Stop, as main holds them', async () => {
    const main = answering('RB3E')
    renderPage()
    await startTestCue(main)
    const led = button('Red LED 1')
    await act(async () => {
      fireEvent.click(led)
    })
    expect(button('Red LED 1')).toHaveAttribute('aria-pressed', 'true')

    await act(async () => {
      fireEvent.click(button('Stop Test Cue'))
    })

    await waitFor(() => expect(button('Red LED 1')).toHaveAttribute('aria-pressed', 'false'))
  })

  it('shows the LEDs dark after the controllers restart', async () => {
    const main = answering('RB3E')
    renderPage()
    await startTestCue(main)
    await act(async () => {
      fireEvent.click(button('Red LED 1'))
    })
    expect(button('Red LED 1')).toHaveAttribute('aria-pressed', 'true')

    act(() => emitIpc(RENDERER_RECEIVE.LIFECYCLE_PHASE_CHANGED, 'restarting'))
    act(() => emitIpc(RENDERER_RECEIVE.LIFECYCLE_PHASE_CHANGED, 'running'))

    expect(button('Red LED 1')).toHaveAttribute('aria-pressed', 'false')
  })
})
