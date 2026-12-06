/** @jest-environment jsdom */
/**
 * What the wizard shows when main will not put it into console mode, whether main refuses or the
 * call rejects, that closing it hands console mode back either way, and that a StrictMode remount
 * keeps it.
 */
import { describe, expect, it, jest, beforeEach } from '@jest/globals'
import { StrictMode } from 'react'
import { act, screen, waitFor } from '@testing-library/react'
import type { RenderWithProvidersResult } from '@renderer/tests/helpers/renderWithProviders'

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
jest.mock('./LightsDmxPreview3D', () => ({ __esModule: true, default: () => null }))
jest.mock('./MovingHeadCalibrationWizard/WizardBeamPreview', () => ({
  __esModule: true,
  WizardBeamPreview: () => null,
}))
jest.mock('@renderer/hooks/useIpcPreviewSender', () => ({ useIpcPreviewSender: () => {} }))

import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc } from '@renderer/tests/helpers/ipcListenerStub'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import * as ipcApi from '../ipcApi'
import { lightingPrefsAtom, myDmxLightsAtom } from '../atoms'
import { FixtureTypes, type DmxFixture } from '../../../photonics-dmx/types'
import MovingHeadCalibrationWizard from './MovingHeadCalibrationWizard'
import {
  createMockLightingConfig,
  rgbMovingHeadLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'

const light = rgbMovingHeadLight({
  id: 'mh-1',
  name: 'Moving head',
  label: 'Moving head',
  position: 0,
  channels: { masterDimmer: 1, pan: 2, tilt: 3, red: 4, green: 5, blue: 6 },
})

const wizard = (
  <MovingHeadCalibrationWizard
    light={light}
    rigId="rig-1"
    lightingConfig={createMockLightingConfig({ frontLights: [] })}
    onClose={() => {}}
    onComplete={() => {}}
  />
)

const renderWizard = (): RenderWithProvidersResult => renderWithProviders(wizard)

describe('MovingHeadCalibrationWizard console mode', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('shows the refusal main answers with', async () => {
    jest.mocked(ipcApi.enableConsole).mockResolvedValue({ success: false, error: 'rig busy' })

    renderWizard()

    expect(await screen.findByText(/Could not enable DMX console mode: rig busy/)).toBeTruthy()
  })

  it('shows an enable that rejects', async () => {
    jest.mocked(ipcApi.enableConsole).mockRejectedValue(new Error('channel gone'))

    renderWizard()

    await waitFor(() =>
      expect(screen.getByText(/Could not enable DMX console mode: channel gone/)).toBeTruthy(),
    )
  })

  it('stops driving the fixture and shows why when main leaves console mode', async () => {
    renderWizard()
    await screen.findByText(/Total degrees of pan travel/)

    act(() => emitIpc(RENDERER_RECEIVE.CONSOLE_LEFT, { reason: 'The controllers stopped.' }))

    expect(screen.getByText('The controllers stopped.')).toBeTruthy()
    expect(screen.queryByText(/Total degrees of pan travel/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
  })

  it('hands DMX output back when the wizard closes before the console opens', async () => {
    let openConsole!: (result: { success: true }) => void
    jest.mocked(ipcApi.enableConsole).mockImplementation(
      (() =>
        new Promise((resolve) => {
          openConsole = resolve
        })) as never,
    )

    const view = renderWizard()
    view.unmount()

    // Main answers a disable that arrives first with success and does nothing, so one sent now
    // would be lost and the enable behind it would latch console mode for the session.
    expect(jest.mocked(ipcApi.disableConsole)).not.toHaveBeenCalled()

    openConsole({ success: true })

    await waitFor(() => expect(jest.mocked(ipcApi.disableConsole)).toHaveBeenCalled())
  })

  it('hands DMX output back when the enable rejects after the wizard closes', async () => {
    let failConsole!: (error: Error) => void
    jest.mocked(ipcApi.enableConsole).mockImplementation(
      (() =>
        new Promise((_resolve, reject) => {
          failConsole = reject
        })) as never,
    )

    const view = renderWizard()
    view.unmount()
    expect(jest.mocked(ipcApi.disableConsole)).not.toHaveBeenCalled()

    failConsole(new Error('channel gone'))

    await waitFor(() => expect(jest.mocked(ipcApi.disableConsole)).toHaveBeenCalled())
  })

  it('stays in console mode through the StrictMode remount and leaves it once on unmount', async () => {
    const view = renderWithProviders(<StrictMode>{wizard}</StrictMode>)

    // StrictMode mounts, cleans up and mounts again, so the second enable owns console mode and
    // the first run's hand-back has to stand down.
    await waitFor(() => expect(jest.mocked(ipcApi.enableConsole)).toHaveBeenCalledTimes(2))
    expect(jest.mocked(ipcApi.disableConsole)).not.toHaveBeenCalled()

    view.unmount()

    await waitFor(() => expect(jest.mocked(ipcApi.disableConsole)).toHaveBeenCalledTimes(1))
  })
})

describe('MovingHeadCalibrationWizard output switches', () => {
  const template: DmxFixture = {
    id: 'tpl-1',
    position: 1,
    fixture: FixtureTypes.RGB,
    label: 'Par',
    name: 'Par',
    isStrobeEnabled: false,
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
  }

  async function sacnSwitch(): Promise<HTMLButtonElement> {
    renderWithProviders(wizard, {
      seed: (set) => {
        set(myDmxLightsAtom, [template])
        set(lightingPrefsAtom, {
          dmxOutputConfig: {
            sacnEnabled: true,
            artNetEnabled: false,
            enttecProEnabled: false,
            openDmxEnabled: false,
          },
        })
      },
    })
    return (await screen.findByRole('switch', { name: 'sACN Out' })) as HTMLButtonElement
  }

  beforeEach(() => {
    resetIpcApiMock()
  })

  it('offers an output while the controllers run', async () => {
    jest.mocked(ipcApi.getLifecyclePhase).mockResolvedValue('consoleMode')
    const sacn = await sacnSwitch()

    await waitFor(() => expect(ipcApi.getLifecyclePhase).toHaveBeenCalled())
    expect(sacn.disabled).toBe(false)
  })

  it('holds an output while the controllers restart', async () => {
    jest.mocked(ipcApi.getLifecyclePhase).mockResolvedValue('restarting')
    const sacn = await sacnSwitch()

    await waitFor(() => expect(sacn.disabled).toBe(true))
  })
})
