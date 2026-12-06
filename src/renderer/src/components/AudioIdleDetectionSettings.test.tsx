/** @jest-environment jsdom */
/**
 * The idle-detection times that decide when a quiet room stops counting as a performance.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { AudioGameModeConfig } from '../../../shared/ipcTypes'
import * as ipcApi from '../ipcApi'
import {
  DEFAULT_AUDIO_CONFIG,
  DEFAULT_AUDIO_IDLE_DETECTION,
} from '../../../photonics-dmx/listeners/Audio/AudioConfig'
import AudioIdleDetectionSettings from './AudioIdleDetectionSettings'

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

const loadAudioConfig = jest.mocked(ipcApi.getAudioConfig)
const saveAudioConfig = jest.mocked(ipcApi.saveAudioConfig)

async function renderPanel(): Promise<HTMLInputElement> {
  renderWithProviders(<AudioIdleDetectionSettings />)
  const field = await screen.findByLabelText('Minimum low-energy time (seconds)')
  return field as HTMLInputElement
}

describe('AudioIdleDetectionSettings', () => {
  beforeEach(() => {
    resetIpcApiMock()
    resetIpcListenerStub()
    loadAudioConfig.mockResolvedValue({
      idleDetection: { ...DEFAULT_AUDIO_IDLE_DETECTION, enabled: true, minIdleSeconds: 12 },
    } as never)
  })

  it('keeps a game mode main announces before its read answers', async () => {
    let answerRead!: (config: AudioGameModeConfig) => void
    jest
      .mocked(ipcApi.getAudioGameMode)
      .mockImplementationOnce(() => new Promise((resolve) => (answerRead = resolve)))
    await renderPanel()

    act(() =>
      emitIpc(RENDERER_RECEIVE.AUDIO_GAME_MODE_UPDATE, {
        enabled: true,
        cueDurationMin: 10,
        cueDurationMax: 20,
      }),
    )
    await act(async () => answerRead({ enabled: false, cueDurationMin: 10, cueDurationMax: 20 }))

    expect(screen.queryByText(/^Enable Game Mode in Audio-Reactive Lighting/)).toBeNull()
  })

  it('saves nothing until the user leaves the field', async () => {
    const field = await renderPanel()

    fireEvent.change(field, { target: { value: '3' } })
    fireEvent.change(field, { target: { value: '30' } })
    expect(saveAudioConfig).not.toHaveBeenCalled()

    fireEvent.blur(field)
    await waitFor(() =>
      expect(saveAudioConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          idleDetection: expect.objectContaining({ minIdleSeconds: 30 }),
        }),
      ),
    )
  })

  it('stores the threshold once the slider is let go, however long it is held', async () => {
    await renderPanel()
    const slider = screen.getByRole('slider')

    fireEvent.change(slider, { target: { value: '30' } })
    fireEvent.change(slider, { target: { value: '40' } })
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)))
    expect(saveAudioConfig).not.toHaveBeenCalled()

    fireEvent.pointerUp(slider)
    await waitFor(() => expect(saveAudioConfig).toHaveBeenCalledTimes(1))
    expect(saveAudioConfig).toHaveBeenCalledWith(
      expect.objectContaining({ idleDetection: expect.objectContaining({ thresholdPct: 40 }) }),
    )
  })

  it('paints the threshold track filled to its value', async () => {
    await renderPanel()

    const slider = screen.getByLabelText('Minimum overall energy threshold (%)')
    expect(slider.style.background).toContain(`${(slider as HTMLInputElement).value}%`)
  })

  it('greys the threshold slider while idle detection is off', async () => {
    loadAudioConfig.mockResolvedValue({
      ...DEFAULT_AUDIO_CONFIG,
      idleDetection: { ...DEFAULT_AUDIO_IDLE_DETECTION, enabled: false },
    })
    await renderPanel()

    const slider = screen.getByLabelText('Minimum overall energy threshold (%)')
    expect(slider).toBeDisabled()
    expect(slider.className).toContain('disabled:opacity-50')
    expect(slider.className).toContain('disabled:cursor-not-allowed')
    expect(slider.style.background).toMatch(/#9ca3af|rgb\(156, 163, 175\)/)
  })

  it('greys the threshold number box while idle detection is off', async () => {
    loadAudioConfig.mockResolvedValue({
      ...DEFAULT_AUDIO_CONFIG,
      idleDetection: { ...DEFAULT_AUDIO_IDLE_DETECTION, enabled: false },
    })
    await renderPanel()

    const box = screen.getByLabelText('Minimum overall energy threshold percent')
    expect(box).toBeDisabled()
    expect(box.className).toContain('disabled:opacity-50')
    expect(box.className).toContain('disabled:cursor-not-allowed')
  })

  it('leaves the saved time alone when the field is cleared', async () => {
    const field = await renderPanel()

    fireEvent.change(field, { target: { value: '' } })
    fireEvent.blur(field)

    expect(saveAudioConfig).not.toHaveBeenCalled()
    expect(field).toHaveValue(12)
  })
})
