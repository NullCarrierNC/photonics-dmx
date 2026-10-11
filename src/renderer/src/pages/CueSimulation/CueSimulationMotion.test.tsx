/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../../ipcApi'
import CueSimulationMotion from './CueSimulationMotion'

jest.mock(
  '../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

describe('CueSimulationMotion', () => {
  beforeEach(() => {
    resetIpcApiMock()
    jest
      .mocked(ipcApi.getYargMotionCueGroups)
      .mockResolvedValue([{ id: 'sweeps', name: 'Sweeps', cueCount: 2 }])
  })

  it('shows the motion pickers and controls without opening anything', async () => {
    renderWithProviders(<CueSimulationMotion />)

    expect(await screen.findByRole('option', { name: 'Sweeps' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Start simulating motion cue' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Motion Cue Simulation' })).toBeNull()
  })
})
