/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc } from '@renderer/tests/helpers/ipcListenerStub'
import * as ipcApi from '../ipcApi'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { ConfigStrobeType, type LightingConfiguration } from '../../../photonics-dmx/types'
import { DockedLightsDmxPreview } from './LiveDmxPreview'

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
jest.mock('./LightsDmxPreview', () => ({
  __esModule: true,
  default: ({ headerAction }: { headerAction?: React.ReactNode }) => (
    <div data-testid="preview-card">{headerAction}</div>
  ),
}))

const config: LightingConfiguration = {
  numLights: 0,
  lightLayout: { id: 'front', label: 'Front' },
  strobeType: ConfigStrobeType.None,
  frontLights: [],
  backLights: [],
  strobeLights: [],
}

const popOuts = (dmxPreview: boolean) => ({ dmxPreview, audioPreview: false })

describe('DockedLightsDmxPreview', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('opens the preview in its own window from the card', async () => {
    renderWithProviders(<DockedLightsDmxPreview lightingConfig={config} />)

    fireEvent.click(screen.getByRole('button', { name: 'Open in its own window' }))

    await waitFor(() => expect(ipcApi.openDmxPreviewWindow).toHaveBeenCalled())
  })

  it('shows a placeholder while the preview window is open', async () => {
    jest.mocked(ipcApi.getPopOutWindows).mockResolvedValue(popOuts(true))

    renderWithProviders(<DockedLightsDmxPreview lightingConfig={config} />)

    expect(await screen.findByText('The preview is open in its own window.')).toBeTruthy()
    expect(screen.queryByTestId('preview-card')).toBeNull()
  })

  it('closes the preview window from the placeholder', async () => {
    jest.mocked(ipcApi.getPopOutWindows).mockResolvedValue(popOuts(true))
    renderWithProviders(<DockedLightsDmxPreview lightingConfig={config} />)

    fireEvent.click(await screen.findByRole('button', { name: 'Bring back' }))

    await waitFor(() => expect(ipcApi.closeDmxPreviewWindow).toHaveBeenCalled())
  })

  it('follows the preview window as it opens and closes', async () => {
    renderWithProviders(<DockedLightsDmxPreview lightingConfig={config} />)
    await waitFor(() => expect(ipcApi.getPopOutWindows).toHaveBeenCalled())

    act(() => emitIpc(RENDERER_RECEIVE.POP_OUTS_CHANGED, popOuts(true)))
    expect(screen.queryByTestId('preview-card')).toBeNull()

    act(() => emitIpc(RENDERER_RECEIVE.POP_OUTS_CHANGED, popOuts(false)))
    expect(screen.getByTestId('preview-card')).toBeTruthy()
  })
})
