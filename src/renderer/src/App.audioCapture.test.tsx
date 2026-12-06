/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, waitFor } from '@testing-library/react'
import { ipcApiMock, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import {
  FakeAnalyser,
  FakeAudioContext,
  FakeTrack,
  fakeStream,
} from '@renderer/tests/helpers/fakeAudioCapture'
import { audioListenerEnabledAtom, senderErrorAtom } from './atoms'
import { toastsAtom } from './hooks/useToast'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { DEFAULT_AUDIO_CONFIG } from '../../photonics-dmx/listeners/Audio/AudioConfig'

jest.mock(
  './ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)
jest.mock(
  './utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)
jest.mock('./components/LeftMenu', () => ({ __esModule: true, default: () => null }))
jest.mock('./components/Header', () => ({ __esModule: true, default: () => null }))
jest.mock('./components/StatusBar', () => ({ __esModule: true, default: () => null }))
jest.mock('./components/LifecycleFailedBanner', () => ({ __esModule: true, default: () => null }))
jest.mock('./components/MasterOutputSidebar', () => ({
  __esModule: true,
  default: () => null,
  MASTER_OUTPUT_SIDEBAR_WIDTH_PX: 99,
}))
jest.mock('./components/AppPageRouter', () => ({ AppPageRouter: () => null }))
jest.mock('./assets/images/photonics-icon.png', () => 'photonics-icon.png')

import App from './App'
import { DarkModeProvider } from './DarkModeProvider'

let track: FakeTrack
let contexts: FakeAudioContext[]
let getUserMedia: () => Promise<unknown>

beforeEach(() => {
  resetIpcApiMock()
  resetIpcListenerStub()

  track = new FakeTrack('USB Audio CODEC')
  const stream = fakeStream(track)
  contexts = []
  getUserMedia = async () => stream
  Object.defineProperty(globalThis.navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: () => getUserMedia(), enumerateDevices: async () => [] },
  })
  Object.defineProperty(globalThis, 'AudioContext', {
    configurable: true,
    value: function AudioContextStub() {
      const context = new FakeAudioContext({
        analyser: new FakeAnalyser(),
        source: { connect: jest.fn(), disconnect: jest.fn() },
        close: jest.fn(() => Promise.resolve()),
      })
      contexts.push(context)
      return context
    },
  })
})

afterEach(() => cleanup())

/** The main window after main switches audio on for the fake device. */
function switchedOn() {
  const view = renderWithProviders(
    <DarkModeProvider>
      <App />
    </DarkModeProvider>,
    { seed: (set) => set(audioListenerEnabledAtom, true) },
  )
  act(() => emitIpc(RENDERER_RECEIVE.AUDIO_ENABLE, { ...DEFAULT_AUDIO_CONFIG, deviceId: 'usb-1' }))
  return view
}

/** The main window with audio running on the fake device. */
async function capturing() {
  const view = switchedOn()
  await waitFor(() => expect(contexts).toHaveLength(1))
  return view
}

function toastMessages(store: ReturnType<typeof renderWithProviders>['store']): string[] {
  return store.get(toastsAtom).map((toast) => toast.message)
}

describe('audio capture losing its device', () => {
  it('turns audio off with one message naming the device when it is unplugged', async () => {
    const { store } = await capturing()

    act(() => {
      track.dispatchEvent(new Event('ended'))
    })

    await waitFor(() => expect(ipcApiMock.setAudioEnabled).toHaveBeenCalledWith(false))
    expect(store.get(audioListenerEnabledAtom)).toBe(false)
    expect(toastMessages(store)).toEqual([expect.stringContaining('"USB Audio CODEC"')])
    expect(track.stop).toHaveBeenCalled()
  })

  it('turns audio off with one message when the system stops audio processing', async () => {
    const { store } = await capturing()

    act(() => contexts[0].enter('closed'))

    await waitFor(() => expect(ipcApiMock.setAudioEnabled).toHaveBeenCalledWith(false))
    expect(store.get(audioListenerEnabledAtom)).toBe(false)
    expect(toastMessages(store)).toHaveLength(1)
  })

  it('gives one message when the track ends and the context stops together', async () => {
    const { store } = await capturing()

    act(() => {
      track.dispatchEvent(new Event('ended'))
      contexts[0].enter('closed')
    })

    await waitFor(() => expect(ipcApiMock.setAudioEnabled).toHaveBeenCalledWith(false))
    expect(toastMessages(store)).toHaveLength(1)
    expect(ipcApiMock.setAudioEnabled).toHaveBeenCalledTimes(1)
  })

  it('keeps audio on and says nothing while the system pauses audio processing', async () => {
    const { store } = await capturing()

    act(() => {
      contexts[0].enter('interrupted')
      contexts[0].enter('running')
    })

    expect(toastMessages(store)).toEqual([])
    expect(ipcApiMock.setAudioEnabled).not.toHaveBeenCalled()
    expect(store.get(audioListenerEnabledAtom)).toBe(true)
  })

  it('says nothing when audio is switched off', async () => {
    const { store } = await capturing()

    act(() => emitIpc(RENDERER_RECEIVE.AUDIO_DISABLE, undefined))
    act(() => {
      track.dispatchEvent(new Event('ended'))
    })

    expect(toastMessages(store)).toEqual([])
    expect(ipcApiMock.setAudioEnabled).not.toHaveBeenCalled()
    expect(contexts[0].state).toBe('closed')
  })
})

describe('audio capture failing to start', () => {
  it('switches audio off in main and shows why when the device is refused', async () => {
    getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'))

    const { store } = switchedOn()

    await waitFor(() => expect(ipcApiMock.setAudioEnabled).toHaveBeenCalledWith(false))
    expect(store.get(senderErrorAtom)).toContain('Microphone permission denied')
    expect(contexts).toHaveLength(0)
  })
})
