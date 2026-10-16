/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import {
  audioListenerEnabledAtom,
  lightingPrefsAtom,
  myDmxLightsAtom,
  rb3eListenerEnabledAtom,
  yargListenerEnabledAtom,
} from '../atoms'
import type { DmxFixture } from '../../../photonics-dmx/types'
import { FixtureTypes } from '../../../photonics-dmx/types'
import StatusBar from './StatusBar'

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

const validLight: DmxFixture = {
  id: 'tpl-1',
  position: 1,
  fixture: FixtureTypes.RGB,
  label: 'Par',
  name: 'Par',
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
}

interface Seed {
  advanced?: boolean
  audioRunning?: boolean
  yargRunning?: boolean
  rb3Running?: boolean
  lights?: DmxFixture[]
  outputs?: Partial<{
    sacnEnabled: boolean
    artNetEnabled: boolean
    enttecProEnabled: boolean
    openDmxEnabled: boolean
  }>
}

async function renderBar({
  advanced = false,
  audioRunning = false,
  yargRunning = false,
  rb3Running = false,
  lights = [validLight],
  outputs = { sacnEnabled: true },
}: Seed = {}) {
  renderWithProviders(<StatusBar />, {
    seed: (set) => {
      set(myDmxLightsAtom, lights)
      set(lightingPrefsAtom, {
        advancedModeEnabled: advanced,
        dmxOutputConfig: {
          sacnEnabled: false,
          artNetEnabled: false,
          enttecProEnabled: false,
          openDmxEnabled: false,
          ...outputs,
        },
      })
      set(audioListenerEnabledAtom, audioRunning)
      set(yargListenerEnabledAtom, yargRunning)
      set(rb3eListenerEnabledAtom, rb3Running)
    },
  })
  await waitFor(() => expect(ipcApi.getLifecyclePhase).toHaveBeenCalled())
}

const switchNamed = (name: string) => screen.getByRole('switch', { name }) as HTMLButtonElement

describe('StatusBar', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('labels the input and output groups', async () => {
    await renderBar()

    expect(within(screen.getByRole('group', { name: 'Mode' })).getByText('Mode:')).toBeTruthy()
    expect(
      within(screen.getByRole('group', { name: 'DMX Out' })).getByText('DMX Out:'),
    ).toBeTruthy()
  })

  it('starts YARG from its switch', async () => {
    await renderBar()

    const button = switchNamed('YARG')
    await waitFor(() => expect(button.disabled).toBe(false))
    fireEvent.click(button)

    await waitFor(() => expect(ipcApi.enableYarg).toHaveBeenCalled())
  })

  it('offers only the outputs switched on in Preferences', async () => {
    await renderBar({ outputs: { sacnEnabled: true, openDmxEnabled: true } })

    expect(switchNamed('sACN')).toBeTruthy()
    expect(switchNamed('OpenDMX')).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'ArtNet' })).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Enttec Pro' })).toBeNull()
  })

  it('says so when Preferences switch every output off', async () => {
    await renderBar({ outputs: {} })

    expect(screen.getByText('None enabled in Preferences')).toBeTruthy()
  })

  it('leaves audio out of the basic mode while it is off', async () => {
    await renderBar()

    expect(screen.queryByRole('switch', { name: 'Audio' })).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Game mode' })).toBeNull()
  })

  it('offers audio in Advanced Mode, with game mode only once audio runs', async () => {
    await renderBar({ advanced: true })

    expect(switchNamed('Audio')).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'Game mode' })).toBeNull()
  })

  it('shows the game mode switch after the audio switch while audio runs', async () => {
    await renderBar({ advanced: true, audioRunning: true })

    const audio = switchNamed('Audio')
    const gameMode = switchNamed('Game mode')
    expect(audio.compareDocumentPosition(gameMode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('names the running input on a held input switch', async () => {
    await renderBar({ yargRunning: true })

    const button = switchNamed('RB3E')
    expect(button.disabled).toBe(true)
    expect(button.closest('[title]')?.getAttribute('title')).toBe(
      'Only one input runs at a time. Turn off YARG first.',
    )
  })

  it('points held switches at DMX Setup while no lights are set up', async () => {
    await renderBar({ lights: [] })

    for (const name of ['YARG', 'sACN']) {
      const button = switchNamed(name)
      await waitFor(() =>
        expect(button.closest('[title]')?.getAttribute('title')).toMatch(/DMX Setup/),
      )
      expect(button.disabled).toBe(true)
    }
  })

  it('holds the input switches while the DMX Console holds the wire', async () => {
    jest.mocked(ipcApi.getLifecyclePhase).mockResolvedValue('consoleMode')
    await renderBar({ advanced: true })

    for (const name of ['YARG', 'RB3E', 'Audio']) {
      const button = switchNamed(name)
      await waitFor(() => expect(button.disabled).toBe(true))
      expect(button.closest('[title]')?.getAttribute('title')).toBe(
        'Close the DMX Console before enabling an input.',
      )
    }
    expect(switchNamed('sACN').disabled).toBe(false)
  })

  it('gives a free switch no tooltip', async () => {
    await renderBar()

    const button = switchNamed('YARG')
    await waitFor(() => expect(button.disabled).toBe(false))
    expect(button.closest('[title]')).toBeNull()
  })
})
