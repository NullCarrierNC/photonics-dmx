/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import * as ipcApi from '../ipcApi'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { DEFAULT_PREFERENCES } from '../../../services/configuration/configurationDefaults'
import { ConfigStrobeType, type DmxRig } from '../../../photonics-dmx/types'
import type { useDmxPreview } from '../hooks/useDmxPreview'

const rig: DmxRig = {
  id: 'live',
  name: 'Live rig',
  active: true,
  config: {
    numLights: 0,
    lightLayout: { id: 'front', label: 'Front' },
    strobeType: ConfigStrobeType.None,
    frontLights: [],
    backLights: [],
    strobeLights: [],
  },
}
let mockPreview: ReturnType<typeof useDmxPreview> = {
  selectedRig: null,
  rigConfig: null,
  status: 'none',
}

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)
// The console view listens for live DMX values, which needs the preload bridge jsdom has no copy of.
jest.mock(
  '../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)
jest.mock('../hooks/useDmxPreview', () => ({ useDmxPreview: () => mockPreview }))
jest.mock('../hooks/useActivePreviewRigs', () => ({ useActivePreviewRigs: () => [] }))
// The disc/stage preview pulls in a three.js font asset jsdom can't load.
jest.mock('../components/LightsDmxPreview', () => ({
  __esModule: true,
  default: () => <div data-testid="preview-card" />,
}))

import DmxPreviewWindow from './DmxPreviewWindow'

describe('DmxPreviewWindow', () => {
  beforeEach(() => {
    resetIpcApiMock()
    resetIpcListenerStub()
    localStorage.clear()
  })

  it("draws the DMX Console's rig while main holds the console open on it", async () => {
    mockPreview = { selectedRig: rig, rigConfig: rig.config, status: 'ready' }
    const consoleRig: DmxRig = { ...rig, id: 'console', name: 'Console rig' }
    jest.mocked(ipcApi.getDmxRig).mockResolvedValue(consoleRig)
    jest.mocked(ipcApi.getConsoleActive).mockResolvedValue({ active: true, rigId: consoleRig.id })

    renderWithProviders(<DmxPreviewWindow />)

    expect(await screen.findByText('Console rig (DMX Console)')).toBeTruthy()
    expect(screen.getByTestId('preview-card')).toBeTruthy()
    expect(screen.queryByText('Live rig')).toBeNull()
    expect(ipcApi.getDmxRig).toHaveBeenCalledWith(consoleRig.id)
  })

  it('goes back to the live preview when main closes the console', async () => {
    mockPreview = { selectedRig: rig, rigConfig: rig.config, status: 'ready' }
    const consoleRig: DmxRig = { ...rig, id: 'console', name: 'Console rig' }
    jest.mocked(ipcApi.getDmxRig).mockResolvedValue(consoleRig)
    jest.mocked(ipcApi.getConsoleActive).mockResolvedValue({ active: true, rigId: consoleRig.id })
    renderWithProviders(<DmxPreviewWindow />)
    await screen.findByText('Console rig (DMX Console)')

    act(() => emitIpc(RENDERER_RECEIVE.CONSOLE_ACTIVE_CHANGED, { active: false, rigId: null }))

    expect(screen.getByText('Live rig')).toBeTruthy()
    expect(screen.queryByText('Console rig (DMX Console)')).toBeNull()
  })

  it('shows the live preview while main holds the console closed', async () => {
    mockPreview = { selectedRig: rig, rigConfig: rig.config, status: 'ready' }
    jest.mocked(ipcApi.getConsoleActive).mockResolvedValue({ active: false, rigId: null })

    renderWithProviders(<DmxPreviewWindow />)
    await act(async () => {})

    expect(screen.getByText('Live rig')).toBeTruthy()
    expect(screen.queryByText(/\(DMX Console\)/)).toBeNull()
    expect(ipcApi.getDmxRig).not.toHaveBeenCalled()
  })

  it('shows the selected rig without a pop-out button of its own', () => {
    mockPreview = { selectedRig: rig, rigConfig: rig.config, status: 'ready' }

    renderWithProviders(<DmxPreviewWindow />)

    expect(screen.getByText('Live rig')).toBeTruthy()
    expect(screen.getByTestId('preview-card')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open in its own window' })).toBeNull()
  })

  it('says how to get a rig when none is active', async () => {
    mockPreview = { selectedRig: null, rigConfig: null, status: 'none' }

    renderWithProviders(<DmxPreviewWindow />)

    expect(
      await screen.findByText(/^No rig is active\. Choose one with Active DMX Rig/),
    ).toBeTruthy()
  })

  it('names the controls the main window offers while several rigs may be active', async () => {
    mockPreview = { selectedRig: null, rigConfig: null, status: 'none' }
    jest.mocked(ipcApi.getPrefs).mockResolvedValue({
      ...DEFAULT_PREFERENCES,
      advancedModeEnabled: true,
      allowMultipleActiveRigs: true,
    })

    renderWithProviders(<DmxPreviewWindow />)

    expect(
      await screen.findByText(
        'No rig is active. Make one active under Active Rigs in Preferences.',
      ),
    ).toBeTruthy()
  })
})
