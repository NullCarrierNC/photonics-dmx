/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { getDefaultStore } from 'jotai'
import { ipcApiMock, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import {
  currentPageAtom,
  dmxLightsLibraryAtom,
  dmxRigsAtom,
  dmxRigsLoadFailedAtom,
  dmxRigsLoadedAtom,
  myDmxLightsAtom,
  senderEnttecProEnabledAtom,
  senderSacnEnabledAtom,
  sendersNotReachingNetworkAtom,
} from './atoms'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { toastsAtom } from './hooks/useToast'
import { Pages } from './types'
import * as ipcApi from './ipcApi'
import {
  DEFAULT_MOVING_HEAD_FIXTURE_CONFIG,
  FixtureTypes,
  type DmxFixture,
  type RgbMovingHeadFixture,
} from '../../photonics-dmx/types'

jest.mock('./services/AudioCaptureManager', () => ({
  AudioCaptureManager: class {
    start(): Promise<void> {
      return Promise.resolve()
    }
    stop(): void {}
    updateConfig(): void {}
  },
}))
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
jest.mock('./components/LeftMenu', () => ({
  __esModule: true,
  default: ({ onToggleCollapse }: { onToggleCollapse: () => void }) => (
    <button onClick={onToggleCollapse}>Collapse menu</button>
  ),
}))
jest.mock('./components/Header', () => ({ __esModule: true, default: () => 'header' }))
jest.mock('./components/StatusBar', () => ({ __esModule: true, default: () => 'status bar' }))
jest.mock('./components/LifecycleFailedBanner', () => ({ __esModule: true, default: () => null }))
jest.mock('./components/MasterOutputSidebar', () => ({
  __esModule: true,
  default: () => 'master output',
  MASTER_OUTPUT_SIDEBAR_WIDTH_PX: 99,
}))
jest.mock('./components/AppPageRouter', () => ({
  AppPageRouter: ({ currentPage }: { currentPage: string }) => `route:${currentPage}`,
}))
jest.mock('./assets/images/photonics-icon.png', () => 'photonics-icon.png')

import App from './App'
import { DarkModeProvider } from './DarkModeProvider'

const library = [{ id: 'library-light' }]
const myLights = [{ id: 'my-light' }]
const rigs = [{ id: 'rig-1' }]
const calibratedSpot: RgbMovingHeadFixture = {
  id: 'my-light',
  position: 0,
  fixture: FixtureTypes.RGBMH,
  label: 'Spot',
  name: 'Spot',
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
  config: { ...DEFAULT_MOVING_HEAD_FIXTURE_CONFIG, invertPan: true },
}

function renderApp(page: Pages = Pages.Status, store?: ReturnType<typeof getDefaultStore>) {
  return renderWithProviders(
    <DarkModeProvider>
      <App />
    </DarkModeProvider>,
    { seed: (set) => set(currentPageAtom, page), store },
  )
}

beforeEach(() => {
  resetIpcApiMock()
  resetIpcListenerStub()
  ipcApiMock.getAppVersion.mockResolvedValue('1.2.3' as never)
  ipcApiMock.getPrefs.mockResolvedValue({} as never)
  ipcApiMock.getValidationErrors.mockResolvedValue([] as never)
  ipcApiMock.getCorruptRecoveryEvents.mockResolvedValue({ files: [] } as never)
  ipcApiMock.getAudioEnabled.mockResolvedValue(false as never)
  ipcApiMock.getLightLibrary.mockResolvedValue(library as never)
  ipcApiMock.getMyLights.mockResolvedValue(myLights as never)
  ipcApiMock.getDmxRigs.mockResolvedValue(rigs as never)
})

afterEach(() => cleanup())

describe('App', () => {
  it('loads the light library, my lights and the rigs into their atoms', async () => {
    const { store } = renderApp()

    await waitFor(() => expect(store.get(dmxRigsAtom)).toEqual(rigs))
    expect(store.get(dmxLightsLibraryAtom)).toEqual(library)
    expect(store.get(myDmxLightsAtom)).toEqual(myLights)
  })

  it('marks a failed rig read until a restart reads the rigs', async () => {
    ipcApiMock.getDmxRigs.mockImplementationOnce(() => Promise.reject(new Error('read failed')))
    const { store } = renderApp()

    await waitFor(() => expect(store.get(dmxRigsLoadFailedAtom)).toBe(true))
    expect(store.get(dmxRigsLoadedAtom)).toBe(false)

    act(() => emitIpc(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, undefined))

    await waitFor(() => expect(store.get(dmxRigsLoadedAtom)).toBe(true))
    expect(store.get(dmxRigsLoadFailedAtom)).toBe(false)
    expect(store.get(dmxRigsAtom)).toEqual(rigs)
  })

  it('reads the light templates again after a controller restart', async () => {
    const { store } = renderApp()
    await waitFor(() => expect(store.get(myDmxLightsAtom)).toEqual(myLights))

    jest.mocked(ipcApi.getMyLights).mockResolvedValue([calibratedSpot])
    act(() => emitIpc(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, undefined))

    await waitFor(() => expect(store.get(myDmxLightsAtom)).toEqual([calibratedSpot]))
  })

  it('takes the light templates main announces', async () => {
    const { store } = renderApp()
    await waitFor(() => expect(store.get(myDmxLightsAtom)).toEqual(myLights))

    act(() => emitIpc(RENDERER_RECEIVE.MY_LIGHTS_CHANGED, [calibratedSpot]))

    expect(store.get(myDmxLightsAtom)).toEqual([calibratedSpot])
  })

  it('keeps an announced template list over a read that answers after it', async () => {
    let answerRead!: (lights: DmxFixture[]) => void
    jest
      .mocked(ipcApi.getMyLights)
      .mockImplementationOnce(() => new Promise<DmxFixture[]>((resolve) => (answerRead = resolve)))
    const { store } = renderApp()
    await waitFor(() => expect(ipcApiMock.getMyLights).toHaveBeenCalled())

    act(() => emitIpc(RENDERER_RECEIVE.MY_LIGHTS_CHANGED, [calibratedSpot]))
    await act(async () => answerRead([]))

    expect(store.get(myDmxLightsAtom)).toEqual([calibratedSpot])
  })

  it('keeps a sender failure main announces before its sender read answers', async () => {
    const store = getDefaultStore()
    store.set(senderSacnEnabledAtom, false)
    let answerStatus!: () => void
    jest.mocked(ipcApi.getSystemStatus).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answerStatus = () =>
            resolve({
              success: true,
              isYargEnabled: false,
              isRb3Enabled: false,
              liveInput: null,
              rb3Mode: 'none',
              senderStatus: {
                sacn: true,
                artnet: false,
                enttecpro: false,
                opendmx: false,
                ipc: false,
              },
              notReachingNetwork: {},
            })
        }),
    )
    renderApp(Pages.Status, store)
    await waitFor(() => expect(answerStatus).toBeDefined())

    act(() => emitIpc(RENDERER_RECEIVE.SENDER_START_FAILED, { sender: 'sacn', error: 'no route' }))
    await act(async () => answerStatus())

    expect(store.get(senderSacnEnabledAtom)).toBe(false)
  })

  it('holds a sender main reports as not reaching the network until it recovers', async () => {
    const store = getDefaultStore()
    renderApp(Pages.Status, store)

    act(() =>
      emitIpc(RENDERER_RECEIVE.SENDER_NETWORK_STATE, {
        sender: 'artnet',
        failing: true,
        error: 'send EHOSTUNREACH 10.0.0.5:6454',
      }),
    )
    expect(store.get(sendersNotReachingNetworkAtom)).toEqual({
      artnet: 'send EHOSTUNREACH 10.0.0.5:6454',
    })

    act(() => emitIpc(RENDERER_RECEIVE.SENDER_NETWORK_STATE, { sender: 'artnet', failing: false }))
    expect(store.get(sendersNotReachingNetworkAtom)).toEqual({})
  })

  it('shows a sender main reported as not reaching the network before the window opened', async () => {
    jest.mocked(ipcApi.getSystemStatus).mockResolvedValue({
      success: true,
      isYargEnabled: false,
      isRb3Enabled: false,
      liveInput: null,
      rb3Mode: 'none',
      senderStatus: { sacn: false, artnet: true, enttecpro: false, opendmx: false, ipc: false },
      notReachingNetwork: { artnet: 'send EHOSTUNREACH 10.0.0.5:6454' },
    })
    const { store } = renderApp()

    await waitFor(() =>
      expect(store.get(sendersNotReachingNetworkAtom)).toEqual({
        artnet: 'send EHOSTUNREACH 10.0.0.5:6454',
      }),
    )
  })

  it('shows why a sender stayed off after a restart and leaves its switch off', async () => {
    const status = (enttecpro: boolean) => ({
      success: true as const,
      isYargEnabled: false,
      isRb3Enabled: false,
      liveInput: null,
      rb3Mode: 'none' as const,
      senderStatus: { sacn: false, artnet: false, enttecpro, opendmx: false, ipc: false },
      notReachingNetwork: {},
    })
    jest.mocked(ipcApi.getSystemStatus).mockResolvedValue(status(true))
    const { store } = renderApp()
    await waitFor(() => expect(store.get(senderEnttecProEnabledAtom)).toBe(true))

    jest.mocked(ipcApi.getSystemStatus).mockResolvedValue(status(false))
    act(() =>
      emitIpc(RENDERER_RECEIVE.SENDER_START_FAILED, {
        sender: 'enttecpro',
        error: 'Device not configured',
      }),
    )
    act(() => emitIpc(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, undefined))

    await waitFor(() => expect(ipcApi.getSystemStatus).toHaveBeenCalledTimes(4))
    expect(store.get(senderEnttecProEnabledAtom)).toBe(false)
    expect(store.get(toastsAtom).map((toast) => toast.message)).toEqual([
      'Failed to start ENTTECPRO sender: Device not configured',
    ])
  })

  it('routes the current page and follows a page change', async () => {
    const { store } = renderApp(Pages.About)

    expect(screen.getByText('route:About')).toBeInTheDocument()

    act(() => store.set(currentPageAtom, Pages.Preferences))

    expect(screen.getByText('route:Preferences')).toBeInTheDocument()
    await waitFor(() => expect(ipcApiMock.getDmxRigs).toHaveBeenCalled())
  })

  it('lays out the header, status bar and master output around the page', async () => {
    renderApp()

    expect(screen.getByText('header')).toBeInTheDocument()
    expect(screen.getByText('status bar')).toBeInTheDocument()
    expect(screen.getByText('master output')).toBeInTheDocument()
    expect(await screen.findByText(/^Photonics DMX\s*1\.2\.3$/)).toBeInTheDocument()
  })

  it('collapses the left menu and saves that it is collapsed', async () => {
    renderApp()
    await screen.findByText(/^Photonics DMX\s*1\.2\.3$/)

    fireEvent.click(screen.getByRole('button', { name: 'Collapse menu' }))

    await waitFor(() =>
      expect(ipcApiMock.savePrefs).toHaveBeenCalledWith({ leftMenuCollapsed: true }),
    )
    expect(screen.queryByText(/^Photonics DMX\s*1\.2\.3$/)).not.toBeInTheDocument()
  })
})
