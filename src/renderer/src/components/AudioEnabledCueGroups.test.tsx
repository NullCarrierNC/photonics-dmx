/** @jest-environment jsdom */
import { describe, expect, it, jest, beforeEach } from '@jest/globals'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import AudioEnabledCueGroups from './AudioEnabledCueGroups'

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

const getAudioCueGroups = jest.mocked(ipcApi.getAudioCueGroups)
const getEnabledAudioCueGroups = jest.mocked(ipcApi.getEnabledAudioCueGroups)
const getDisabledAudioCues = jest.mocked(ipcApi.getDisabledAudioCues)
const setEnabledAudioCueGroups = jest.mocked(ipcApi.setEnabledAudioCueGroups)
const setDisabledAudioCues = jest.mocked(ipcApi.setDisabledAudioCues)
const getAvailableAudioCues = jest.mocked(ipcApi.getAvailableAudioCues)

function seedHappyPath(): void {
  getAudioCueGroups.mockResolvedValue([
    { id: 'g1', name: 'Group 1', description: 'desc1', hasGameModeCue: true },
    { id: 'g2', name: 'Group 2', description: 'desc2', hasGameModeCue: true },
  ])
  getEnabledAudioCueGroups.mockResolvedValue(['g1'])
  getDisabledAudioCues.mockResolvedValue({})
  setEnabledAudioCueGroups.mockResolvedValue({ success: true })
  setDisabledAudioCues.mockResolvedValue({ success: true })
  getAvailableAudioCues.mockResolvedValue([{ id: 'c1', description: 'cue 1' }])
}

describe('AudioEnabledCueGroups', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('surfaces a per-row error when lazy-loading cues fails, and Retry re-runs the fetch', async () => {
    seedHappyPath()
    getAvailableAudioCues
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce([{ id: 'c1', description: 'cue 1' }])

    renderWithProviders(<AudioEnabledCueGroups />)
    expect(screen.getByRole('heading', { name: /Audio Lighting Cue Groups/i })).toBeInTheDocument()
    await screen.findByRole('button', { name: /Group 1/ })

    fireEvent.click(screen.getByRole('button', { name: /Group 1/ }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('boom')

    fireEvent.click(screen.getByRole('button', { name: /retry/i }))

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    expect(screen.getByText(/cue 1/)).toBeInTheDocument()
  })

  it('surfaces an inline persistence error when the enabled-cue-group save fails', async () => {
    seedHappyPath()
    setEnabledAudioCueGroups.mockResolvedValueOnce({ success: false, error: 'save failed' })

    renderWithProviders(<AudioEnabledCueGroups />)
    expect(screen.getByRole('heading', { name: /Audio Lighting Cue Groups/i })).toBeInTheDocument()
    await screen.findByRole('button', { name: /Group 1/ })

    const enableCheckboxes = screen.getAllByRole('checkbox', { name: /Enable Group/ })
    fireEvent.click(enableCheckboxes[1])

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('save failed')
  })

  it('saves a fast follow-up toggle after the one before it and shows its failure', async () => {
    seedHappyPath()
    // First toggle: setEnabled hangs until we resolve it.
    let firstResolve!: (v: { success: true }) => void
    const firstPromise = new Promise<{ success: true }>((resolve) => {
      firstResolve = resolve
    })
    setEnabledAudioCueGroups
      .mockReturnValueOnce(firstPromise)
      // Second toggle: setEnabled resolves immediately with failure.
      .mockResolvedValueOnce({ success: false, error: 'fast failure' })

    renderWithProviders(<AudioEnabledCueGroups />)
    expect(screen.getByRole('heading', { name: /Audio Lighting Cue Groups/i })).toBeInTheDocument()
    await screen.findByRole('button', { name: /Group 1/ })

    const enableCheckboxes = screen.getAllByRole('checkbox', { name: /Enable Group/ })
    const group2Checkbox = enableCheckboxes[1] as HTMLInputElement

    fireEvent.click(group2Checkbox)
    fireEvent.click(group2Checkbox)

    await waitFor(() => expect(setEnabledAudioCueGroups).toHaveBeenCalledTimes(1))
    await new Promise((r) => setTimeout(r, 0))
    expect(setEnabledAudioCueGroups).toHaveBeenCalledTimes(1)

    firstResolve({ success: true })

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('fast failure')
    expect(setEnabledAudioCueGroups).toHaveBeenCalledTimes(2)
  })

  it('gives a group with only strobes no share of the Game Mode picks', async () => {
    seedHappyPath()
    getAudioCueGroups.mockResolvedValue([
      { id: 'g1', name: 'Group 1', description: '', hasGameModeCue: true },
      { id: 'g2', name: 'Group 2', description: '', hasGameModeCue: true },
      { id: 'g3', name: 'Strobes', description: '', hasGameModeCue: false },
    ])
    getEnabledAudioCueGroups.mockResolvedValue(['g1', 'g2', 'g3'])

    renderWithProviders(<AudioEnabledCueGroups />)

    expect(await screen.findByText('never picked')).toBeInTheDocument()
    expect(screen.getAllByText('about 50% of picks')).toHaveLength(2)
  })
})
