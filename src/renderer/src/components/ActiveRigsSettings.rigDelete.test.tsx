/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { refused, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import { dmxRigsAtom, lightingPrefsAtom } from '../atoms'
import { toastsAtom } from '../hooks/useToast'
import { ConfigStrobeType, type DmxRig, type WireSenderId } from '../../../photonics-dmx/types'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

import ActiveRigsSettings from './ActiveRigsSettings'

function rig(id: string, name: string, outputs?: WireSenderId[]): DmxRig {
  return {
    id,
    name,
    active: true,
    config: {
      numLights: 0,
      lightLayout: { id: 'front', label: 'Front only' },
      strobeType: ConfigStrobeType.None,
      frontLights: [],
      backLights: [],
      strobeLights: [],
    },
    ...(outputs ? { outputs } : {}),
  }
}

// The rigs main holds. A save upserts by id and a delete removes, as ConfigurationManager does.
let mainRigs: DmxRig[] = []

beforeEach(() => {
  resetIpcApiMock()
  mainRigs = [rig('r1', 'Rig A'), rig('r2', 'Rig B', ['sacn'])]
  jest.mocked(ipcApi.getDmxRigs).mockImplementation(async () => [...mainRigs])
  jest.mocked(ipcApi.saveDmxRig).mockImplementation(async (saved: DmxRig) => {
    mainRigs = [...mainRigs.filter((held) => held.id !== saved.id), saved]
    return { success: true }
  })
  jest.mocked(ipcApi.deleteDmxRig).mockImplementation(async (id: string) => {
    mainRigs = mainRigs.filter((held) => held.id !== id)
    return { success: true }
  })
})

afterEach(() => cleanup())

function renderPanel() {
  return renderWithProviders(<ActiveRigsSettings />, {
    seed: (set) => {
      set(dmxRigsAtom, [...mainRigs])
      set(lightingPrefsAtom, { allowMultipleActiveRigs: true })
    },
  }).store
}

async function deleteRigA(): Promise<void> {
  fireEvent.click(screen.getAllByText('Delete')[0]!)
  await act(async () => {
    fireEvent.click(screen.getByText('Yes'))
  })
  await waitFor(() => expect(ipcApi.deleteDmxRig).toHaveBeenCalledWith('r1'))
}

describe('ActiveRigsSettings rig delete', () => {
  it('keeps the routing of a rig main lists beside another after the delete', async () => {
    renderPanel()
    await waitFor(() => expect(ipcApi.getDmxRigs).toHaveBeenCalledTimes(1))
    await screen.findByText('Rig B')
    // Another window adds a rig this panel has not read.
    mainRigs = [...mainRigs, rig('r3', 'Rig C')]

    await deleteRigA()

    expect(await screen.findByText('Rig C')).toBeInTheDocument()
    expect(mainRigs.find((held) => held.id === 'r2')?.outputs).toEqual(['sacn'])
  })

  it('says so when the routing of the rig left cannot be cleared', async () => {
    const store = renderPanel()
    await screen.findByText('Rig B')
    jest.mocked(ipcApi.saveDmxRig).mockImplementation(async () => refused('EPERM: rigs.json'))

    await deleteRigA()

    await waitFor(() =>
      expect(store.get(toastsAtom).map((toast) => toast.message)).toEqual([
        'Rig deleted: Rig A, but the output routing of Rig B could not be cleared. EPERM: rigs.json',
      ]),
    )
    expect(mainRigs.map((held) => held.outputs)).toEqual([['sacn']])
  })

  it('shows a rig list that fails to load', async () => {
    jest.mocked(ipcApi.getDmxRigs).mockRejectedValue(new Error('offline'))
    const store = renderPanel()

    await waitFor(() =>
      expect(store.get(toastsAtom).map((toast) => toast.message)).toEqual([
        'Failed to load the rigs. offline',
      ]),
    )
  })
})
