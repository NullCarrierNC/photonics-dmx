/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import * as ipcApi from '../ipcApi'
import type { DmxFixture } from '../../../photonics-dmx/types'
import { FixtureTypes } from '../../../photonics-dmx/types'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import AudioPreviewPage from './AudioPreviewPage'
import { yargListenerEnabledAtom } from '../atoms'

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

jest.mock('../components/CuePreviewAudio', () => ({
  __esModule: true,
  default: () => null,
}))

const validLight: DmxFixture = {
  id: 'tpl-1',
  position: 1,
  fixture: FixtureTypes.RGB,
  label: 'Par',
  name: 'Par',
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
}

const audioSwitch = () => screen.getByRole('switch', { name: 'Enable Audio' }) as HTMLButtonElement

async function renderPage() {
  renderWithProviders(<AudioPreviewPage />)
  await waitFor(() => expect(ipcApi.getLifecyclePhase).toHaveBeenCalled())
}

describe('AudioPreviewPage audio switch', () => {
  beforeEach(() => {
    resetIpcApiMock()
    resetIpcListenerStub()
    jest.mocked(ipcApi.getMyLights).mockResolvedValue([validLight])
  })

  it('is free once main reports a configured light and running controllers', async () => {
    await renderPage()

    await waitFor(() => expect(audioSwitch().disabled).toBe(false))
    expect(audioSwitch().closest('[title]')).toBeNull()
  })

  it.each([
    ['restarting', 'The lighting controllers are starting or stopping.'],
    ['consoleMode', 'Close the DMX Console before enabling an input.'],
  ] as const)('is held while the controllers are %s', async (phase, reason) => {
    jest.mocked(ipcApi.getLifecyclePhase).mockResolvedValue(phase)
    await renderPage()

    await waitFor(() =>
      expect(audioSwitch().closest('[title]')?.getAttribute('title')).toBe(reason),
    )
    expect(audioSwitch().disabled).toBe(true)
  })

  it('names the running input while it is held', async () => {
    renderWithProviders(<AudioPreviewPage />, {
      seed: (set) => set(yargListenerEnabledAtom, true),
    })

    await waitFor(() =>
      expect(audioSwitch().closest('[title]')?.getAttribute('title')).toBe(
        'Only one input runs at a time. Turn off YARG first.',
      ),
    )
  })

  it('is held while no light is configured', async () => {
    jest.mocked(ipcApi.getMyLights).mockResolvedValue([])
    await renderPage()

    await waitFor(() =>
      expect(audioSwitch().closest('[title]')?.getAttribute('title')).toMatch(/DMX Setup/),
    )
    expect(audioSwitch().disabled).toBe(true)
  })

  it('follows lights configured after it opened', async () => {
    jest.mocked(ipcApi.getMyLights).mockResolvedValueOnce([])
    await renderPage()
    await waitFor(() => expect(audioSwitch().closest('[title]')).not.toBeNull())

    act(() => {
      emitIpc(RENDERER_RECEIVE.MY_LIGHTS_CHANGED, [validLight])
    })

    await waitFor(() => expect(audioSwitch().disabled).toBe(false))
  })

  it('follows lights changed by a controller restart', async () => {
    await renderPage()
    await waitFor(() => expect(audioSwitch().disabled).toBe(false))
    jest.mocked(ipcApi.getMyLights).mockResolvedValue([])

    act(() => {
      emitIpc(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, undefined)
    })

    await waitFor(() => expect(audioSwitch().disabled).toBe(true))
  })
})
