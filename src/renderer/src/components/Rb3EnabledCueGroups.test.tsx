/** @jest-environment jsdom */
import { describe, expect, it, jest, beforeEach } from '@jest/globals'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc } from '@renderer/tests/helpers/ipcListenerStub'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import * as ipcApi from '../ipcApi'
import { lightingPrefsAtom } from '../atoms'
import Rb3EnabledCueGroups from './Rb3EnabledCueGroups'

jest.mock(
  '../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

const getRb3CueGroups = jest.mocked(ipcApi.getRb3CueGroups)
const getEnabledRb3CueGroups = jest.mocked(ipcApi.getEnabledRb3CueGroups)
const getDisabledRb3Cues = jest.mocked(ipcApi.getDisabledRb3Cues)
const setEnabledRb3CueGroups = jest.mocked(ipcApi.setEnabledRb3CueGroups)
const setDisabledRb3Cues = jest.mocked(ipcApi.setDisabledRb3Cues)
const getAvailableRb3Cues = jest.mocked(ipcApi.getAvailableRb3Cues)

function seedHappyPath(): void {
  getRb3CueGroups.mockResolvedValue([
    { id: 'rg1', name: 'RB3 Group 1', description: 'desc1', cueTypes: [] },
    { id: 'rg2', name: 'RB3 Group 2', description: 'desc2', cueTypes: [] },
  ])
  getEnabledRb3CueGroups.mockResolvedValue(['rg1'])
  getDisabledRb3Cues.mockResolvedValue({})
  setEnabledRb3CueGroups.mockResolvedValue({ success: true })
  setDisabledRb3Cues.mockResolvedValue({ success: true })
  getAvailableRb3Cues.mockResolvedValue([
    {
      id: 'cue1',
      yargDescription: 'yarg desc',
      rb3Description: 'rb3 cue 1 desc',
      groupName: 'RB3 Group 1',
    },
  ])
}

describe('Rb3EnabledCueGroups', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('surfaces an inline error when lazy-loading RB3 cues fails, and Retry recovers', async () => {
    seedHappyPath()
    getAvailableRb3Cues.mockRejectedValueOnce(new Error('cue load boom')).mockResolvedValueOnce([
      {
        id: 'cue1',
        yargDescription: 'yarg desc',
        rb3Description: 'rb3 cue 1 desc',
        groupName: 'RB3 Group 1',
      },
    ])

    renderWithProviders(<Rb3EnabledCueGroups />)
    expect(screen.getByRole('heading', { name: /RB3 Lighting Cue Groups/i })).toBeInTheDocument()
    await screen.findByRole('button', { name: /RB3 Group 1/ })

    fireEvent.click(screen.getByRole('button', { name: /RB3 Group 1/ }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('cue load boom')

    fireEvent.click(screen.getByRole('button', { name: /retry/i }))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByText(/rb3 cue 1 desc/)).toBeInTheDocument()
  })

  it('surfaces an inline persistence error when the enabled-cue-group save fails', async () => {
    seedHappyPath()
    setEnabledRb3CueGroups.mockResolvedValueOnce({ success: false, error: 'rb3 save failed' })

    renderWithProviders(<Rb3EnabledCueGroups />)
    expect(screen.getByRole('heading', { name: /RB3 Lighting Cue Groups/i })).toBeInTheDocument()
    await screen.findByRole('button', { name: /RB3 Group 1/ })

    const enableCheckboxes = screen.getAllByRole('checkbox', { name: /Enable RB3 Group/ })
    fireEvent.click(enableCheckboxes[1])

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('rb3 save failed')
  })

  it('shows the RB3 wording for a cue and falls back to the YARG one', async () => {
    getRb3CueGroups.mockResolvedValue([
      { id: 'g1', name: 'Group One', description: '', cueTypes: [] },
    ])
    getEnabledRb3CueGroups.mockResolvedValue(['g1'])
    getDisabledRb3Cues.mockResolvedValue({})
    getAvailableRb3Cues.mockResolvedValue([
      {
        id: 'Chorus',
        yargDescription: 'yarg wording',
        rb3Description: 'rb3 wording',
        groupName: 'Group One',
      },
      {
        id: 'Verse',
        yargDescription: 'shared wording',
        rb3Description: '',
        groupName: 'Group One',
      },
    ])

    renderWithProviders(<Rb3EnabledCueGroups />)
    await screen.findByText('Group One')
    fireEvent.click(screen.getByRole('button', { name: /Group One/ }))

    expect(await screen.findByText(/rb3 wording/)).toBeInTheDocument()
    expect(screen.getByText(/shared wording/)).toBeInTheDocument()
    expect(screen.queryByText(/yarg wording/)).toBeNull()
  })

  it('shows a group enabled elsewhere', async () => {
    seedHappyPath()
    renderWithProviders(<Rb3EnabledCueGroups />)
    await screen.findByRole('button', { name: /RB3 Group 1/ })

    getEnabledRb3CueGroups.mockResolvedValue(['rg1', 'rg2'])
    await act(async () => emitIpc(RENDERER_RECEIVE.RB3_CUE_GROUPS_CHANGED, undefined))

    const enableCheckboxes = screen.getAllByRole('checkbox', { name: /Enable RB3 Group/ })
    await waitFor(() => expect(enableCheckboxes[1]).toBeChecked())
  })

  it('shows each group its part of the total weight in Advanced Mode', async () => {
    seedHappyPath()
    getEnabledRb3CueGroups.mockResolvedValue(['rg1', 'rg2'])
    jest.mocked(ipcApi.getCueGroupWeights).mockResolvedValue({ rg1: 100 })

    renderWithProviders(<Rb3EnabledCueGroups />, {
      seed: (set) => set(lightingPrefsAtom, { advancedModeEnabled: true }),
    })

    expect(await screen.findByText('67% of the weight')).toBeInTheDocument()
    expect(screen.getByText('33% of the weight')).toBeInTheDocument()
    expect(ipcApi.getCueGroupWeights).toHaveBeenCalledWith('rb3')
  })

  it('shows the group weights in Advanced Mode', async () => {
    seedHappyPath()
    renderWithProviders(<Rb3EnabledCueGroups />, {
      seed: (set) => set(lightingPrefsAtom, { advancedModeEnabled: true }),
    })
    expect(
      await screen.findByRole('heading', { name: 'RB3 Lighting Group Weights' }),
    ).toBeInTheDocument()
    expect(ipcApi.getCueGroupWeights).toHaveBeenCalledWith('rb3')
  })

  it('hides the group weights outside Advanced Mode', async () => {
    seedHappyPath()
    renderWithProviders(<Rb3EnabledCueGroups />, {
      seed: (set) => set(lightingPrefsAtom, { advancedModeEnabled: false }),
    })
    await screen.findByRole('button', { name: /RB3 Group 1/ })
    expect(screen.queryByRole('heading', { name: 'RB3 Lighting Group Weights' })).toBeNull()
    expect(ipcApi.getCueGroupWeights).not.toHaveBeenCalled()
  })
})
