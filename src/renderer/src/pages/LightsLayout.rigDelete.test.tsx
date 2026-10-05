/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { randomUUID as nodeRandomUUID } from 'node:crypto'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import {
  activeDmxLightsConfigAtom,
  activeRigIdAtom,
  dmxRigsAtom,
  lightingPrefsAtom,
  myDmxLightsAtom,
} from '../atoms'
import { toastsAtom } from '../hooks/useToast'
import {
  ConfigStrobeType,
  FixtureTypes,
  type DmxFixture,
  type DmxRig,
} from '../../../photonics-dmx/types'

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
jest.mock('../components/LightLayoutPreview', () => ({ __esModule: true, default: () => null }))
jest.mock('./LightsLayout/LightsLayoutForm', () => ({ __esModule: true, default: () => null }))
jest.mock('./LightsLayout/LightsLayoutCanvas', () => ({ __esModule: true, default: () => null }))
jest.mock('./LightsLayout/LightsLayoutIntro', () => ({ __esModule: true, default: () => null }))

// Imported after the mocks are set up.
import LightsLayout from './LightsLayout'
import ConfirmModalHost from '../components/ConfirmModalHost'

const fixture: DmxFixture = {
  id: 'f1',
  position: 0,
  fixture: FixtureTypes.RGB,
  label: 'PAR',
  name: 'PAR',
  isStrobeEnabled: false,
  group: '',
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
  universe: 0,
}

function rig(id: string, name: string): DmxRig {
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
  }
}

// The rigs main holds. A save upserts by id and a delete removes, as ConfigurationManager does.
let mainRigs: DmxRig[] = []

beforeEach(() => {
  resetIpcApiMock()
  mainRigs = [rig('r1', 'Rig A'), rig('r2', 'Rig B')]
  jest.mocked(ipcApi.getDmxRigs).mockImplementation(async () => [...mainRigs])
  jest
    .mocked(ipcApi.getDmxRig)
    .mockImplementation(async (id: string) => mainRigs.find((held) => held.id === id))
  jest.mocked(ipcApi.saveDmxRig).mockImplementation(async (saved: DmxRig) => {
    mainRigs = [...mainRigs.filter((held) => held.id !== saved.id), saved]
    return { success: true }
  })
})

afterEach(() => cleanup())

/** Main removes the rig at once and answers once the test releases its restart. */
function deleteWaitsOnRestart(): () => Promise<void> {
  let answer!: () => void
  jest.mocked(ipcApi.deleteDmxRig).mockImplementation((id: string) => {
    mainRigs = mainRigs.filter((held) => held.id !== id)
    return new Promise((resolve) => {
      answer = () => resolve({ success: true })
    })
  })
  return async () => act(async () => answer())
}

function renderPage() {
  const first = mainRigs[0]
  return renderWithProviders(
    <>
      <LightsLayout />
      <ConfirmModalHost />
    </>,
    {
      seed: (set) => {
        set(activeRigIdAtom, first.id)
        set(dmxRigsAtom, [...mainRigs])
        set(activeDmxLightsConfigAtom, first.config)
        set(myDmxLightsAtom, [fixture])
        set(lightingPrefsAtom, { advancedModeEnabled: true })
      },
    },
  ).store
}

async function deleteActiveRig(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
  const prompt = await screen.findByRole('alertdialog')
  fireEvent.click(within(prompt).getByRole('button', { name: 'Delete rig' }))
  await waitFor(() => expect(ipcApi.deleteDmxRig).toHaveBeenCalledTimes(1))
}

describe('LightsLayout rig delete and save', () => {
  it('leaves the rig deleted when Save is clicked during the delete restart', async () => {
    const finishDelete = deleteWaitsOnRestart()
    const store = renderPage()
    await deleteActiveRig()

    fireEvent.click(screen.getByText('Save Changes'))
    await finishDelete()
    await waitFor(() => expect(store.get(toastsAtom)).toHaveLength(1))

    expect(store.get(toastsAtom)[0].message).toBe('Rig deleted: Rig A')
    expect(mainRigs.map((held) => held.id)).toEqual(['r2'])
    expect(store.get(dmxRigsAtom).map((held) => held.id)).toEqual(['r2'])
  })

  it('holds Save Changes until the delete has answered', async () => {
    const finishDelete = deleteWaitsOnRestart()
    renderPage()
    await deleteActiveRig()

    expect(screen.getByText('Save Changes')).toBeDisabled()
    await finishDelete()
    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())
  })

  it('holds Delete while a save is in flight', async () => {
    let answerSave!: () => void
    jest.mocked(ipcApi.saveDmxRig).mockImplementation(
      () =>
        new Promise((resolve) => {
          answerSave = () => resolve({ success: true })
        }),
    )
    renderPage()
    const remove = await screen.findByRole('button', { name: 'Delete' })

    fireEvent.click(screen.getByText('Save Changes'))
    expect(remove).toBeDisabled()
    fireEvent.click(remove)
    await act(async () => answerSave())

    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(ipcApi.deleteDmxRig).not.toHaveBeenCalled()
    await waitFor(() => expect(remove).toBeEnabled())
  })

  it('offers Save Changes again once the delete prompt is declined', async () => {
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    const prompt = await screen.findByRole('alertdialog')
    fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())
    expect(ipcApi.deleteDmxRig).not.toHaveBeenCalled()
  })
})
