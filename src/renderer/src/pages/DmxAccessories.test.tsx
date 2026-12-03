/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { randomUUID as nodeRandomUUID } from 'node:crypto'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import * as ipcApi from '../ipcApi'
import { dmxRigsAtom, confirmRequestAtom, lightingPrefsAtom } from '../atoms'
import { accessoriesAtom, accessoriesLoadedAtom, accessoryStatesAtom } from '../state/accessories'
import { masterOutputAtom } from '../state/masterOutput'
import { fixedAccessory, smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import {
  createMockLightingConfig,
  rgbLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'
import {
  ACCESSORY_CUE_TYPE_OPTIONS,
  cueTypeLabel,
} from '../components/accessories/accessoryDisplay'
import type { DmxRig } from '../../../photonics-dmx/types'

if (typeof (globalThis.crypto as Crypto | undefined)?.randomUUID !== 'function') {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { ...(globalThis.crypto ?? {}), randomUUID: nodeRandomUUID },
  })
}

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

const saveAccessories = jest.mocked(ipcApi.saveAccessories)
const testAccessory = jest.mocked(ipcApi.testAccessory)

import DmxAccessories from './DmxAccessories'
import { ToastStack } from '../components/Toast'
import ConfirmModalHost from '../components/ConfirmModalHost'

const STAGE: DmxRig = {
  id: 'rig-1',
  name: 'Stage',
  active: true,
  config: createMockLightingConfig({
    frontLights: [rgbLight({ channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } })],
  }),
}

function renderPage(
  accessories: DmxAccessory[] = [smokeMachine()],
  prefs: Record<string, unknown> = {},
) {
  return renderWithProviders(
    <>
      <DmxAccessories />
      <ToastStack />
      <ConfirmModalHost />
    </>,
    {
      seed: (set) => {
        set(accessoriesAtom, accessories)
        set(accessoriesLoadedAtom, true)
        set(dmxRigsAtom, [STAGE])
        set(lightingPrefsAtom, prefs)
      },
    },
  )
}

beforeEach(() => {
  resetIpcApiMock()
  resetIpcListenerStub()
})

afterEach(() => {
  cleanup()
})

describe('DmxAccessories', () => {
  it('lists each accessory with its channels and triggers', () => {
    renderPage()

    const card = screen.getByTestId('accessory-smoke-1')
    expect(within(card).getByText('Fogger')).toBeInTheDocument()
    expect(within(card).getByText('Channel 100')).toBeInTheDocument()
    expect(within(card).getByText('Fog, up to 3s')).toBeInTheDocument()
  })

  it('says when there are none', () => {
    renderPage([])

    expect(screen.getByText('No accessories configured')).toBeInTheDocument()
  })

  it('names a cue the Lighting cues trigger offers in its intro', () => {
    renderPage()

    const named = /a cue like (.+?) fires/.exec(document.body.textContent ?? '')?.[1]
    expect(ACCESSORY_CUE_TYPE_OPTIONS.map(cueTypeLabel)).toContain(named)
  })

  it('adds an unnamed accessory with no triggers on the first channel after the rig', async () => {
    renderPage([])

    fireEvent.click(screen.getByRole('button', { name: '+ Accessory' }))
    expect(screen.getByLabelText('DMX Output Channels 1 Channel')).toHaveValue(5)
    expect(screen.getByLabelText('Name')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Hazer' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveAccessories).toHaveBeenCalledTimes(1))
    const [saved] = saveAccessories.mock.calls[0]![0]
    expect(saved).toMatchObject({ name: 'Hazer', triggers: [] })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('saves the enabled checkbox straight from the card', async () => {
    renderPage()

    fireEvent.click(within(screen.getByTestId('accessory-smoke-1')).getByLabelText('Enabled'))

    await waitFor(() =>
      expect(saveAccessories).toHaveBeenCalledWith([smokeMachine({ enabled: false })]),
    )
  })

  it('puts the list back when a save is refused', async () => {
    saveAccessories.mockImplementation(async () => ({ success: false, error: 'disk full' }))
    const { store } = renderPage()

    fireEvent.click(within(screen.getByTestId('accessory-smoke-1')).getByLabelText('Enabled'))

    expect(await screen.findByText('disk full')).toBeInTheDocument()
    expect(store.get(accessoriesAtom)).toEqual([smokeMachine()])
  })

  it('shows why a test fire was refused', async () => {
    testAccessory.mockImplementation(async () => ({
      success: false,
      error: 'Accessories are disabled in Global Output.',
    }))
    renderPage()

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Hold to test' }), { button: 0 })

    expect(await screen.findByText('Accessories are disabled in Global Output.')).toBeVisible()
    expect(testAccessory).toHaveBeenCalledWith('smoke-1', 'down')
  })

  it('marks a channel an active rig uses and asks before saving it', async () => {
    const onDimmer = smokeMachine({ channels: [{ channel: 1, onValue: 255, offValue: 0 }] })
    const { store } = renderPage([onDimmer])

    expect(screen.getByText('Channel 1 is also used by Stage.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByDisplayValue('Fogger'), { target: { value: 'Hazer' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(store.get(confirmRequestAtom)?.title).toBe('Channel conflict'))
    await act(async () => store.get(confirmRequestAtom)!.resolve(false))
    expect(saveAccessories).not.toHaveBeenCalled()
  })

  it('asks before the card enables an accessory on a channel an active rig uses', async () => {
    const onDimmer = smokeMachine({
      enabled: false,
      channels: [{ channel: 1, onValue: 255, offValue: 0 }],
    })
    renderPage([onDimmer])
    const enabled = within(screen.getByTestId('accessory-smoke-1')).getByLabelText('Enabled')

    fireEvent.click(enabled)
    expect(await screen.findByText('Channel conflict')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByText('Channel conflict')).toBeNull())
    expect(saveAccessories).not.toHaveBeenCalled()

    fireEvent.click(enabled)
    fireEvent.click(await screen.findByRole('button', { name: 'Save anyway' }))
    await waitFor(() =>
      expect(saveAccessories).toHaveBeenCalledWith([{ ...onDimmer, enabled: true }]),
    )
  })

  it('asks before the card routes an accessory onto an adapter an active rig uses', async () => {
    const onDimmer = smokeMachine({
      outputs: ['artnet'],
      channels: [{ channel: 1, onValue: 255, offValue: 0 }],
    })
    const { store } = renderPage([onDimmer], {
      dmxOutputConfig: { sacnEnabled: true, artNetEnabled: true },
    })
    act(() => store.set(dmxRigsAtom, [{ ...STAGE, outputs: ['sacn'] }]))

    const adapters = within(screen.getByTestId('accessory-smoke-1')).getByRole('group', {
      name: 'DMX Adapters',
    })
    fireEvent.click(within(adapters).getByLabelText('sACN'))

    await waitFor(() => expect(store.get(confirmRequestAtom)?.title).toBe('Channel conflict'))
    await act(async () => store.get(confirmRequestAtom)!.resolve(false))
    expect(saveAccessories).not.toHaveBeenCalled()
  })

  it('disables an accessory on a channel an active rig uses with no question', async () => {
    const onDimmer = smokeMachine({ channels: [{ channel: 1, onValue: 255, offValue: 0 }] })
    const { store } = renderPage([onDimmer])

    fireEvent.click(within(screen.getByTestId('accessory-smoke-1')).getByLabelText('Enabled'))

    await waitFor(() =>
      expect(saveAccessories).toHaveBeenCalledWith([{ ...onDimmer, enabled: false }]),
    )
    expect(store.get(confirmRequestAtom)).toBeFalsy()
  })

  it('holds Save while a field is out of range', () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('DMX Output Channels 1 Channel'), {
      target: { value: '600' },
    })

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('channel must be a whole number')
  })

  it('shows a firing accessory and that Global Output holds them off', () => {
    const { store } = renderPage()

    act(() => {
      store.set(accessoryStatesAtom, {
        'smoke-1': { id: 'smoke-1', phase: 'firing', remainingMs: 2000, receivedAt: 0 },
      })
      store.set(masterOutputAtom, {
        ...store.get(masterOutputAtom),
        accessoriesOutputEnabled: false,
      })
    })

    expect(screen.getByText(/^Firing/)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(
      'Accessories are disabled in Global Output',
    )
  })

  it('says the DMX Console holds every accessory off while it is open', async () => {
    jest.mocked(ipcApi.getConsoleActive).mockImplementation(async () => ({
      active: true,
      rigId: 'rig',
    }))
    renderPage()

    expect(
      await screen.findByText('The DMX Console holds the output, so every accessory is held off.'),
    ).toBeVisible()
  })

  it('says every accessory is held off while the controllers are stopped after an error', async () => {
    renderPage()

    act(() => emitIpc(RENDERER_RECEIVE.LIFECYCLE_PHASE_CHANGED, 'failed'))

    expect(await screen.findByRole('status')).toHaveTextContent(
      'The lighting controllers stopped after an error, so every accessory is held off.',
    )
  })

  it('shows a fixed value accessory as always on, with no test button', () => {
    renderPage([fixedAccessory()])

    const card = screen.getByTestId('accessory-fan-1')
    expect(within(card).getByText('Always on')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Hold to test' })).toBeNull()
  })

  it('switches an accessory to a fixed value at its off value and drops its triggers', async () => {
    renderPage([])

    fireEvent.click(screen.getByRole('button', { name: '+ Accessory' }))
    expect(screen.getByLabelText('Max duration (seconds)')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'fixed' } })

    expect(screen.queryByText('Triggers')).toBeNull()
    expect(screen.queryByLabelText('Max duration (seconds)')).toBeNull()
    expect(screen.getByLabelText('DMX Output Channels 1 Value')).toHaveValue(0)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Haze' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveAccessories).toHaveBeenCalledTimes(1))
    expect(saveAccessories.mock.calls[0]![0][0]).toMatchObject({
      type: 'fixed',
      channels: [{ channel: 5, value: 0 }],
    })
  })

  it('says an accessory holding the blackout key stays off', () => {
    renderPage(
      [
        smokeMachine({
          enabled: false,
          triggers: [
            {
              type: 'key',
              binding: { code: 'Backquote', ctrl: false, alt: false, shift: true, meta: false },
              mode: 'one-shot',
              scope: 'focused',
            },
          ],
        }),
      ],
      { blackoutShortcutKey: 'backquote', blackoutShortcutScope: 'focused' },
    )

    expect(within(screen.getByTestId('accessory-smoke-1')).getByRole('note')).toHaveTextContent(
      'Shift+Backquote is the blackout key',
    )
  })

  it('holds Save while no enabled DMX adapter is ticked', () => {
    renderPage([smokeMachine()], {
      dmxOutputConfig: { sacnEnabled: true, artNetEnabled: true },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByLabelText('sACN'))
    fireEvent.click(within(dialog).getByLabelText('Art-Net'))

    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Tick at least one DMX adapter')
  })

  it.each([[['sacn']], [['sacn', 'artnet']]] as const)(
    'keeps the stored routing %j while the routing field is hidden',
    async (stored) => {
      renderPage([smokeMachine({ outputs: [...stored] })], {
        dmxOutputConfig: { sacnEnabled: true, artNetEnabled: false },
      })

      fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
      const dialog = within(screen.getByRole('dialog'))
      expect(dialog.queryByRole('note')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))

      await waitFor(() => expect(saveAccessories).toHaveBeenCalledTimes(1))
      expect(saveAccessories.mock.calls[0]![0][0]).toHaveProperty('outputs', stored)
    },
  )

  it('holds Save and says how to route an accessory that reaches no enabled output', () => {
    renderPage([smokeMachine({ outputs: ['artnet'] })], {
      dmxOutputConfig: { sacnEnabled: true, artNetEnabled: false },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const dialog = within(screen.getByRole('dialog'))

    expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(dialog.getByRole('alert')).toHaveTextContent(
      'Not routed to sACN. Turn on a second DMX output in Preferences to choose where this accessory goes.',
    )
  })

  it('switches a DMX adapter straight from the card', async () => {
    renderPage([smokeMachine()], {
      dmxOutputConfig: { sacnEnabled: true, artNetEnabled: true },
    })

    const adapters = within(screen.getByTestId('accessory-smoke-1')).getByRole('group', {
      name: 'DMX Adapters',
    })
    fireEvent.click(within(adapters).getByLabelText('Art-Net'))

    await waitFor(() =>
      expect(saveAccessories).toHaveBeenCalledWith([
        smokeMachine({ outputs: ['sacn', 'enttecpro', 'opendmx'] }),
      ]),
    )
  })

  it('keeps the last routed adapter ticked on the card', () => {
    renderPage([smokeMachine({ outputs: ['sacn'] })], {
      dmxOutputConfig: { sacnEnabled: true, artNetEnabled: true },
    })

    const card = within(screen.getByTestId('accessory-smoke-1'))
    expect(card.getByLabelText('sACN')).toBeChecked()
    expect(card.getByLabelText('sACN')).toBeDisabled()
    expect(card.getByLabelText('Art-Net')).not.toBeChecked()
    expect(card.getByLabelText('Art-Net')).toBeEnabled()
  })

  it('shows no adapter choice on the card with one adapter enabled', () => {
    renderPage([smokeMachine({ outputs: ['artnet'] })], {
      dmxOutputConfig: { sacnEnabled: true, artNetEnabled: false },
    })

    const card = within(screen.getByTestId('accessory-smoke-1'))
    expect(card.queryByRole('group', { name: 'DMX Adapters' })).toBeNull()
    expect(card.getByRole('note')).toHaveTextContent('Not routed to sACN.')
  })

  it('lists the lighting cues alphabetically with none ticked, and holds Save until one is', () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Add a trigger'), { target: { value: 'cue-types' } })

    const cues = screen
      .getAllByRole('checkbox')
      .filter((box) => box.closest('li')?.textContent?.startsWith('Lighting cues'))
    const labels = cues.map((box) => box.parentElement!.textContent!)
    expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b)))
    expect(cues.some((box) => (box as HTMLInputElement).checked)).toBe(false)
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('Tick at least one lighting cue.')

    fireEvent.click(cues[0]!)
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('shows a typed duration as typed and refuses it in seconds', () => {
    renderPage()

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const maxDuration = screen.getByLabelText('Max duration (seconds)')
    fireEvent.change(maxDuration, { target: { value: '0.05' } })

    expect(maxDuration).toHaveValue(0.05)
    expect(screen.getByRole('alert')).toHaveTextContent('Max duration must be 0.1 to 60 seconds.')
  })

  it('keeps the triggers and durations across a switch to fixed and back', async () => {
    const strobed = smokeMachine({
      triggers: [{ type: 'strobe' }],
      maxDurationMs: 5000,
      cooldownMs: 2000,
      channels: [{ channel: 100, onValue: 200, offValue: 10 }],
    })
    renderPage([strobed])

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'fixed' } })
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'triggered' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(saveAccessories).toHaveBeenCalledTimes(1))
    expect(saveAccessories.mock.calls[0]![0][0]).toEqual(strobed)
  })
})
