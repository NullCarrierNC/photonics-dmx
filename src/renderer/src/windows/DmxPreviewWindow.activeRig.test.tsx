/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import * as ipcApi from '../ipcApi'
import { previewRigIdAtom } from '../atoms'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { DmxValuesPayload } from '../../../shared/ipcTypes'
import { ConfigStrobeType, type DmxRig } from '../../../photonics-dmx/types'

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
// The disc/stage preview pulls in a three.js font asset jsdom can't load.
jest.mock('../components/LightsDmxPreview', () => ({
  __esModule: true,
  default: ({ dmxValues }: { dmxValues: Record<number, number> }) => (
    <div data-testid="preview-values">{JSON.stringify(dmxValues)}</div>
  ),
}))

import DmxPreviewWindow from './DmxPreviewWindow'

const rig = (id: string, name: string, active: boolean): DmxRig => ({
  id,
  name,
  active,
  config: {
    numLights: 0,
    lightLayout: { id: 'front', label: 'Front' },
    strobeType: ConfigStrobeType.None,
    frontLights: [],
    backLights: [],
    strobeLights: [],
  },
})

let rigsOnDisk: DmxRig[] = []
let frameCallbacks: FrameRequestCallback[] = []

function makeActive(id: string): void {
  rigsOnDisk = rigsOnDisk.map((r) => ({ ...r, active: r.id === id }))
}

function sendLiveValues(rigBuffers: Record<string, Record<number, number>>): void {
  act(() => emitIpc(RENDERER_RECEIVE.DMX_VALUES, { kind: 'rigs', rigBuffers } as DmxValuesPayload))
  const due = frameCallbacks
  frameCallbacks = []
  act(() => due.forEach((cb) => cb(0)))
}

describe('DmxPreviewWindow when the active rig changes elsewhere', () => {
  beforeEach(() => {
    resetIpcApiMock()
    resetIpcListenerStub()
    localStorage.clear()
    frameCallbacks = []
    rigsOnDisk = [rig('a', 'Rig A', true), rig('b', 'Rig B', false)]
    jest
      .mocked(ipcApi.getActiveRigs)
      .mockImplementation(async () => rigsOnDisk.filter((r) => r.active))
    jest
      .mocked(ipcApi.getDmxRig)
      .mockImplementation(async (id: string) => rigsOnDisk.find((r) => r.id === id))
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frameCallbacks.push(cb)
      return frameCallbacks.length
    })
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
    localStorage.clear()
  })

  it('shows the new rig and its live values after the restart', async () => {
    const { store } = renderWithProviders(<DmxPreviewWindow />, {
      seed: (set) => set(previewRigIdAtom, 'a'),
    })
    await screen.findByText('Rig A')

    makeActive('b')
    act(() => emitIpc(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, undefined))

    await screen.findByText('Rig B')
    expect(store.get(previewRigIdAtom)).toBe('b')
    sendLiveValues({ b: { 1: 200 } })
    expect(screen.getByTestId('preview-values').textContent).toBe('{"1":200}')
  })

  it('follows a rig write whose restart did not finish', async () => {
    renderWithProviders(<DmxPreviewWindow />, { seed: (set) => set(previewRigIdAtom, 'a') })
    await screen.findByText('Rig A')

    makeActive('b')
    act(() => emitIpc(RENDERER_RECEIVE.DMX_RIGS_CHANGED, undefined))

    await screen.findByText('Rig B')
  })

  it('keeps the new rig when the old rig answers after the switch', async () => {
    renderWithProviders(<DmxPreviewWindow />, { seed: (set) => set(previewRigIdAtom, 'a') })
    await screen.findByText('Rig A')

    let answerOldRig: (() => void) | null = null
    jest.mocked(ipcApi.getDmxRig).mockImplementation(async (id: string) => {
      if (id === 'a') await new Promise<void>((resolve) => (answerOldRig = resolve))
      return rigsOnDisk.find((r) => r.id === id)
    })
    makeActive('b')
    act(() => emitIpc(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, undefined))
    await screen.findByText('Rig B')

    await act(async () => {
      answerOldRig?.()
      await Promise.resolve()
    })
    await waitFor(() => expect(screen.getByText('Rig B')).toBeTruthy())
    expect(screen.queryByText('Rig A')).toBeNull()
  })
})

describe('DmxPreviewWindow while the rig loads', () => {
  beforeEach(() => {
    resetIpcApiMock()
    resetIpcListenerStub()
    localStorage.clear()
    rigsOnDisk = [rig('a', 'Rig A', true)]
    jest
      .mocked(ipcApi.getActiveRigs)
      .mockImplementation(async () => rigsOnDisk.filter((r) => r.active))
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('says the rig is loading while its read is unanswered', async () => {
    jest.mocked(ipcApi.getDmxRig).mockReturnValue(new Promise(() => {}))
    renderWithProviders(<DmxPreviewWindow />, { seed: (set) => set(previewRigIdAtom, 'a') })

    expect(await screen.findByText('Loading the rig…')).toBeTruthy()
    expect(screen.queryByText(/No rig is active/)).toBeNull()
  })

  it('says the rig is loading while the active rigs are unread', async () => {
    jest.mocked(ipcApi.getActiveRigs).mockReturnValue(new Promise(() => {}))
    renderWithProviders(<DmxPreviewWindow />)

    expect(await screen.findByText('Loading the rig…')).toBeTruthy()
    expect(screen.queryByText(/No rig is active/)).toBeNull()
  })

  it('says the rig could not be loaded when its read fails', async () => {
    jest.mocked(ipcApi.getDmxRig).mockRejectedValue(new Error('offline'))
    renderWithProviders(<DmxPreviewWindow />, { seed: (set) => set(previewRigIdAtom, 'a') })

    expect(await screen.findByText('Could not load the rig to preview.')).toBeTruthy()
    expect(screen.queryByText(/No rig is active/)).toBeNull()
  })

  it('says no rig is active once main answers with none', async () => {
    rigsOnDisk = [rig('a', 'Rig A', false)]
    renderWithProviders(<DmxPreviewWindow />)

    expect(await screen.findByText(/^No rig is active\./)).toBeTruthy()
  })
})
