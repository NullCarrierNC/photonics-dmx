/** @jest-environment jsdom */
import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals'
import { screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import type { DmxFixture, DmxRig } from '../../../photonics-dmx/types'
import {
  createMockLightingConfig,
  customFixture,
  rgbFixture,
  rgbLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import { dmxRigsAtom, myDmxLightsAtom } from './../atoms'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

const saveMyLights = jest.mocked(ipcApi.saveMyLights)

import LightTemplates from './LightTemplates'
import ConfirmModalHost from '../components/ConfirmModalHost'

const PAR = rgbFixture({
  id: 'par',
  name: 'Front PAR',
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
})

function rigUsing(templateId: string): DmxRig {
  return {
    id: 'rig-1',
    name: 'Stage',
    active: true,
    config: createMockLightingConfig({
      frontLights: [rgbLight({ id: 'A', fixtureId: templateId })],
    }),
  }
}

function renderPage(lights: DmxFixture[], rigs: DmxRig[]) {
  return renderWithProviders(
    <>
      <LightTemplates />
      <ConfirmModalHost />
    </>,
    {
      seed: (set) => {
        set(myDmxLightsAtom, lights)
        set(dmxRigsAtom, rigs)
      },
    },
  )
}

const NO_MASTER = { ...PAR, channels: { ...PAR.channels, masterDimmer: 0 } }

/** Opens the PAR and saves it as it stands. */
function openAndSave(): void {
  fireEvent.click(screen.getByText('Front PAR'))
  fireEvent.click(screen.getByText('Save'))
}

beforeEach(() => {
  resetIpcApiMock()
})
afterEach(() => cleanup())

describe('saving a light a rig uses with no master dimmer channel', () => {
  it('says the rig lights stay dark while the master is unset', async () => {
    renderPage([NO_MASTER], [rigUsing('par')])

    openAndSave()

    const prompt = await screen.findByRole('alertdialog')
    expect(prompt).toHaveTextContent(
      'Master Dimmer has no DMX channel yet. Lights in your rigs that use Front PAR stay dark until Front PAR has a Master Dimmer.',
    )
    expect(saveMyLights).not.toHaveBeenCalled()
  })

  it('saves the light as it stands when the user saves anyway', async () => {
    renderPage([NO_MASTER], [rigUsing('par')])

    openAndSave()
    const prompt = await screen.findByRole('alertdialog')
    fireEvent.click(within(prompt).getByRole('button', { name: 'Save anyway' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(saveMyLights).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'par',
        channels: expect.objectContaining({ masterDimmer: 0 }),
      }),
    ])
  })

  it('keeps the editor open when the user goes back to it', async () => {
    renderPage([NO_MASTER], [rigUsing('par')])

    openAndSave()
    const prompt = await screen.findByRole('alertdialog')
    fireEvent.click(within(prompt).getByRole('button', { name: 'Keep editing' }))

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(saveMyLights).not.toHaveBeenCalled()
  })

  it('saves without asking when no rig uses the light', async () => {
    renderPage([NO_MASTER], [rigUsing('another-template')])

    openAndSave()

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(saveMyLights).toHaveBeenCalledTimes(1)
  })
})

describe('saving a light a rig uses with another channel at 0', () => {
  it('saves without asking', async () => {
    renderPage([PAR], [rigUsing('par')])

    fireEvent.click(screen.getByText('Front PAR'))
    fireEvent.click(screen.getByLabelText('Use Hardware Strobe Channel?'))
    fireEvent.click(screen.getByText('Save'))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(saveMyLights).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'par',
        channels: expect.objectContaining({ strobeChannel: 0 }),
      }),
    ])
  })
})

describe('saving a custom light a rig uses', () => {
  const BAR = customFixture({
    id: 'bar',
    name: 'Bar',
    extraChannels: [
      { type: 'red', channel: 1 },
      { type: 'green', channel: 2 },
    ],
  })

  it('says the rig lights stay dark while it has no first channel', async () => {
    const { extraChannels: _extraChannels, ...noRows } = BAR
    renderPage([noRows], [rigUsing('bar')])

    fireEvent.click(screen.getByText('Bar'))
    fireEvent.click(screen.getByText('Save'))

    const prompt = await screen.findByRole('alertdialog')
    expect(prompt).toHaveTextContent(
      'Bar has no first channel yet. Lights in your rigs that use Bar stay dark until it has one.',
    )
  })

  it('says its rig lights move once its first channel is removed', async () => {
    renderPage([BAR], [rigUsing('bar')])

    fireEvent.click(screen.getByText('Bar'))
    fireEvent.click(screen.getByLabelText('Remove Red'))
    fireEvent.click(screen.getByText('Save'))

    const prompt = await screen.findByRole('alertdialog')
    expect(prompt).toHaveTextContent(
      'Lights in your rigs that use Bar are addressed by its first channel, which moved from channel 1 to channel 2. They keep their address, so their other channels move to different DMX channels.',
    )
    expect(saveMyLights).not.toHaveBeenCalled()
  })

  it('saves without asking when its first channel stays where it is', async () => {
    renderPage([BAR], [rigUsing('bar')])

    fireEvent.click(screen.getByText('Bar'))
    fireEvent.click(screen.getByLabelText('Remove Green'))
    fireEvent.click(screen.getByText('Save'))

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(saveMyLights).toHaveBeenCalledTimes(1)
  })
})
