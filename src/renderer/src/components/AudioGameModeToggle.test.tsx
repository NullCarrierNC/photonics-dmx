/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import * as ipcApi from '../ipcApi'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { AudioGameModeConfig } from '../../../shared/ipcTypes'
import AudioGameModeToggle from './AudioGameModeToggle'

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

const gameMode = (enabled: boolean): AudioGameModeConfig => ({
  enabled,
  cueDurationMin: 10,
  cueDurationMax: 20,
})

describe('AudioGameModeToggle', () => {
  beforeEach(() => {
    resetIpcApiMock()
    resetIpcListenerStub()
  })

  it('shows the game mode main holds and follows its announcements', async () => {
    jest.mocked(ipcApi.getAudioGameMode).mockResolvedValue(gameMode(true))
    renderWithProviders(<AudioGameModeToggle />)
    const toggle = screen.getByRole('switch', { name: 'Game mode' })

    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
    act(() => emitIpc(RENDERER_RECEIVE.AUDIO_GAME_MODE_UPDATE, gameMode(false)))

    expect(toggle).toHaveAttribute('aria-checked', 'false')
  })

  it('rings the switch on keyboard focus only', () => {
    renderWithProviders(<AudioGameModeToggle />)
    const toggle = screen.getByRole('switch', { name: 'Game mode' })
    expect(toggle).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-blue-500')
    expect(toggle).not.toHaveClass('focus:ring-2')
  })

  it('keeps a game mode main announces before its read answers', async () => {
    let answerRead!: (config: AudioGameModeConfig) => void
    jest
      .mocked(ipcApi.getAudioGameMode)
      .mockImplementationOnce(() => new Promise((resolve) => (answerRead = resolve)))
    renderWithProviders(<AudioGameModeToggle />)

    act(() => emitIpc(RENDERER_RECEIVE.AUDIO_GAME_MODE_UPDATE, gameMode(true)))
    await act(async () => answerRead(gameMode(false)))

    expect(screen.getByRole('switch', { name: 'Game mode' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  })
})
