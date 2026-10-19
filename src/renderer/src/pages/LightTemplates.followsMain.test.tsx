/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import {
  DEFAULT_MOVING_HEAD_FIXTURE_CONFIG,
  FixtureTypes,
  type RgbFixture,
  type RgbMovingHeadFixture,
} from '../../../photonics-dmx/types'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import * as ipcApi from '../ipcApi'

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

import LightTemplates from './LightTemplates'
import { useMyLightsSync } from '../hooks/useMyLightsSync'

const par: RgbFixture = {
  id: 'tpl-par',
  position: 0,
  fixture: FixtureTypes.RGB,
  label: 'PAR',
  name: 'Front PAR',
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
}

const spot: RgbMovingHeadFixture = {
  id: 'tpl-mh',
  position: 1,
  fixture: FixtureTypes.RGBMH,
  label: 'Spot',
  name: 'Spot',
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
  config: { ...DEFAULT_MOVING_HEAD_FIXTURE_CONFIG },
}

const calibratedSpot: RgbMovingHeadFixture = {
  ...spot,
  config: { ...DEFAULT_MOVING_HEAD_FIXTURE_CONFIG, invertPan: true, panHome: 80 },
}

function MainWindowLights() {
  useMyLightsSync()
  return <LightTemplates />
}

beforeEach(() => {
  resetIpcApiMock()
  resetIpcListenerStub()
  jest.mocked(ipcApi.getMyLights).mockResolvedValue([par, spot])
})
afterEach(() => cleanup())

describe('Light Templates after main writes a template', () => {
  it('saves the calibrated template main announced beside the edited one', async () => {
    renderWithProviders(<MainWindowLights />)
    fireEvent.click(await screen.findByText('Front PAR'))

    act(() => emitIpc(RENDERER_RECEIVE.MY_LIGHTS_CHANGED, [par, calibratedSpot]))
    fireEvent.click(screen.getByText('Save'))

    const saveMyLights = jest.mocked(ipcApi.saveMyLights)
    await waitFor(() => expect(saveMyLights).toHaveBeenCalledTimes(1))
    const [saved] = saveMyLights.mock.calls[0]
    expect(saved.find((light) => light.id === 'tpl-mh')).toEqual(calibratedSpot)
  })
})
