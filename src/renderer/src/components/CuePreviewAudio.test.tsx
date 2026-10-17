/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc } from '@renderer/tests/helpers/ipcListenerStub'
import * as ipcApi from '../ipcApi'
import { audioDataAtom, myDmxLightsAtom } from '../atoms'
import { FixtureTypes, type DmxFixture } from '../../../photonics-dmx/types'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { AudioLightingData } from '../../../photonics-dmx/listeners/Audio/AudioTypes'
import {
  DEFAULT_AUDIO_BANDS,
  DEFAULT_AUDIO_CONFIG,
} from '../../../photonics-dmx/listeners/Audio/AudioConfig'
import CuePreviewAudio from './CuePreviewAudio'
import AudioPreviewPage from '../pages/AudioPreviewPage'
import AudioPreferencesTabContent from './AudioPreferencesTabContent'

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

const frame: AudioLightingData = {
  timestamp: 0,
  overallLevel: 0.4,
  bpm: 120,
  beatDetected: false,
  energy: 0.4,
}

const withBand = (name: string) => ({
  ...DEFAULT_AUDIO_CONFIG,
  bands: [{ ...DEFAULT_AUDIO_BANDS[0], name }, ...DEFAULT_AUDIO_BANDS.slice(1)],
})

const popOutButton = () => screen.queryByRole('button', { name: 'Open in its own window' })
const popOuts = (audioPreview: boolean) => ({ dmxPreview: false, audioPreview })

describe('CuePreviewAudio', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('names the bands as stored, without needing prefs loaded', async () => {
    jest.mocked(ipcApi.getAudioConfig).mockResolvedValue(withBand('Rumble'))

    renderWithProviders(<CuePreviewAudio />, { seed: (set) => set(audioDataAtom, frame) })

    expect(await screen.findByText('Rumble')).toBeTruthy()
  })

  it('follows band changes made in another window', async () => {
    renderWithProviders(<CuePreviewAudio />, { seed: (set) => set(audioDataAtom, frame) })
    await waitFor(() => expect(ipcApi.getAudioConfig).toHaveBeenCalled())

    act(() => emitIpc(RENDERER_RECEIVE.AUDIO_CONFIG_UPDATE, withBand('Thump')))

    expect(screen.getByText('Thump')).toBeTruthy()
  })

  it('offers no pop-out unless the host asks for one', () => {
    renderWithProviders(<CuePreviewAudio />, { seed: (set) => set(audioDataAtom, frame) })

    expect(popOutButton()).toBeNull()
  })

  it('opens the analyzer in its own window', async () => {
    renderWithProviders(<CuePreviewAudio canPopOut />, {
      seed: (set) => set(audioDataAtom, frame),
    })

    fireEvent.click(popOutButton()!)

    await waitFor(() => expect(ipcApi.openAudioPreviewWindow).toHaveBeenCalled())
  })

  it('offers the pop-out while it waits for audio', () => {
    renderWithProviders(<CuePreviewAudio canPopOut />)

    expect(screen.getByText('Waiting for audio data...')).toBeTruthy()
    expect(popOutButton()).toBeTruthy()
  })

  it('keeps the gain and noise floor controls while it waits for audio', async () => {
    renderWithProviders(<CuePreviewAudio showAudioQuickControls />)

    expect(screen.getByText('Waiting for audio data...')).toBeTruthy()
    expect(await screen.findByText('Noise Floor')).toBeTruthy()
  })

  it('shows a placeholder while the analyzer window is open, and closes it from there', async () => {
    jest.mocked(ipcApi.getPopOutWindows).mockResolvedValue(popOuts(true))
    renderWithProviders(<CuePreviewAudio canPopOut />, {
      seed: (set) => set(audioDataAtom, frame),
    })

    fireEvent.click(await screen.findByRole('button', { name: 'Bring back' }))

    expect(screen.getByText('The Spectrum Analyzer is open in its own window.')).toBeTruthy()
    await waitFor(() => expect(ipcApi.closeAudioPreviewWindow).toHaveBeenCalled())
  })

  it('comes back once the analyzer window closes', async () => {
    renderWithProviders(<CuePreviewAudio canPopOut />, {
      seed: (set) => set(audioDataAtom, frame),
    })
    await waitFor(() => expect(ipcApi.getPopOutWindows).toHaveBeenCalled())

    act(() => emitIpc(RENDERER_RECEIVE.POP_OUTS_CHANGED, popOuts(true)))
    expect(screen.queryByText('120 BPM')).toBeNull()

    act(() => emitIpc(RENDERER_RECEIVE.POP_OUTS_CHANGED, popOuts(false)))
    expect(screen.getByText('120 BPM')).toBeTruthy()
  })
})

describe('AudioPreviewPage', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('carries the gain and noise floor controls under the spectrum', async () => {
    renderWithProviders(<AudioPreviewPage />, { seed: (set) => set(audioDataAtom, frame) })

    expect(await screen.findByText('Noise Floor')).toBeTruthy()
    expect(popOutButton()).toBeNull()
  })
})

describe('AudioPreferencesTabContent', () => {
  const template: DmxFixture = {
    id: 'tpl-1',
    position: 1,
    fixture: FixtureTypes.RGB,
    label: 'Par',
    name: 'Par',
    isStrobeEnabled: false,
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
  }
  const audioSwitch = () =>
    screen.getByRole('switch', { name: 'Enable Audio' }) as HTMLButtonElement

  beforeEach(() => {
    resetIpcApiMock()
  })

  it('offers Enable Audio while the controllers run and a light is configured', async () => {
    renderWithProviders(<AudioPreferencesTabContent />, {
      seed: (set) => set(myDmxLightsAtom, [template]),
    })

    await waitFor(() => expect(ipcApi.getLifecyclePhase).toHaveBeenCalled())
    expect(audioSwitch().disabled).toBe(false)
  })

  it.each([
    ['restarting', 'The lighting controllers are starting or stopping.'],
    ['consoleMode', 'Close the DMX Console before enabling an input.'],
  ] as const)('holds Enable Audio while the controllers are %s', async (phase, reason) => {
    jest.mocked(ipcApi.getLifecyclePhase).mockResolvedValue(phase)
    renderWithProviders(<AudioPreferencesTabContent />, {
      seed: (set) => set(myDmxLightsAtom, [template]),
    })

    await waitFor(() =>
      expect(audioSwitch().closest('[title]')?.getAttribute('title')).toBe(reason),
    )
    expect(audioSwitch().disabled).toBe(true)
  })

  it('holds Enable Audio while no light is configured', async () => {
    renderWithProviders(<AudioPreferencesTabContent />)

    await waitFor(() => expect(audioSwitch().disabled).toBe(true))
  })

  it('shows the analyzer without its quick controls, even while its own window is open', async () => {
    renderWithProviders(<AudioPreferencesTabContent />, {
      seed: (set) => set(audioDataAtom, frame),
    })
    act(() => emitIpc(RENDERER_RECEIVE.POP_OUTS_CHANGED, popOuts(true)))

    expect(screen.getByRole('heading', { name: 'Spectrum Analyzer' })).toBeTruthy()
    expect(screen.getByText('120 BPM')).toBeTruthy()
    expect(popOutButton()).toBeNull()
    expect(await screen.findAllByText('Noise Floor')).toHaveLength(1)
    expect(screen.queryByLabelText('Strobe threshold numeric')).toBeNull()
  })
})
