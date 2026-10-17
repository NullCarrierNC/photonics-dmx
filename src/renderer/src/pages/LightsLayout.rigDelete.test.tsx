/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { randomUUID as nodeRandomUUID } from 'node:crypto'
import type { ReactNode } from 'react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import { activeRigIdAtom, dmxRigsAtom, lightingPrefsAtom, myDmxLightsAtom } from '../atoms'
import { toastsAtom } from '../hooks/useToast'
import { pageHasUnsavedChanges } from '../hooks/useUnloadGuard'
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
jest.mock('./LightsLayout/LightsLayoutIntro', () => ({
  __esModule: true,
  default: ({ headerRight }: { headerRight?: ReactNode }) => <>{headerRight}</>,
}))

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
        set(myDmxLightsAtom, [fixture])
        // Every rig here is active, which only several active rigs allow.
        set(lightingPrefsAtom, { advancedModeEnabled: true, allowMultipleActiveRigs: true })
      },
    },
  ).store
}

// A rig write button once it is offered, which needs the rig read answered.
async function offeredButton(name: string): Promise<HTMLElement> {
  const button = await screen.findByRole('button', { name })
  await waitFor(() => expect(button).toBeEnabled())
  return button
}

async function deleteActiveRig(): Promise<void> {
  fireEvent.click(await offeredButton('Delete'))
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
    const remove = await offeredButton('Delete')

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
    fireEvent.click(await offeredButton('Delete'))
    const prompt = await screen.findByRole('alertdialog')
    fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }))

    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())
    expect(ipcApi.deleteDmxRig).not.toHaveBeenCalled()
  })
})

const RIG_WRITES = ['New Rig', 'Duplicate', 'Delete', 'Import Layout', 'Save Changes']

function rigWriteButtons(): HTMLElement[] {
  return RIG_WRITES.map((name) => screen.getByRole('button', { name }))
}

describe('LightsLayout rig writes', () => {
  it('greys every rig write while a delete runs and lists the rigs on disk after it', async () => {
    mainRigs = [rig('r2', 'Rig B'), { ...rig('r1', 'Rig A'), active: false, outputs: ['sacn'] }]
    const finishDelete = deleteWaitsOnRestart()
    const store = renderPage()
    await deleteActiveRig()

    for (const button of rigWriteButtons()) expect(button).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'New Rig' }))
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }))
    await finishDelete()

    await waitFor(() => expect(store.get(dmxRigsAtom).map((held) => held.id)).toEqual(['r1']))
    expect(mainRigs.map((held) => held.id)).toEqual(['r1'])
    expect(ipcApi.saveDmxRig).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'New Rig' })).toBeEnabled()
  })

  it('greys every rig write while New Rig saves', async () => {
    let answerSave!: () => void
    jest.mocked(ipcApi.saveDmxRig).mockImplementation(
      (saved: DmxRig) =>
        new Promise((resolve) => {
          answerSave = () => {
            mainRigs = [...mainRigs, saved]
            resolve({ success: true })
          }
        }),
    )
    renderPage()

    fireEvent.click(await offeredButton('New Rig'))
    await waitFor(() => expect(ipcApi.saveDmxRig).toHaveBeenCalledTimes(1))
    for (const button of rigWriteButtons()) expect(button).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await act(async () => answerSave())

    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(ipcApi.deleteDmxRig).not.toHaveBeenCalled()
    await waitFor(() => {
      for (const button of rigWriteButtons()) expect(button).toBeEnabled()
    })
  })

  it('lists the rigs on disk once New Rig answers', async () => {
    mainRigs = [rig('r1', 'Rig A'), rig('r2', 'Rig B'), rig('r3', 'Rig C')]
    const store = renderPage()
    jest.mocked(ipcApi.saveDmxRig).mockImplementation(async (saved: DmxRig) => {
      // Another window deletes Rig B and the restart refreshes the page's list first.
      mainRigs = [...mainRigs.filter((held) => held.id !== 'r2'), saved]
      store.set(dmxRigsAtom, [...mainRigs])
      return { success: true }
    })

    fireEvent.click(await offeredButton('New Rig'))
    await waitFor(() => expect(ipcApi.saveDmxRig).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'New Rig' })).toBeEnabled())

    expect(store.get(dmxRigsAtom).map((held) => held.id)).toEqual(mainRigs.map((held) => held.id))
    expect(store.get(activeRigIdAtom)).toBe(mainRigs[2].id)
  })
})

describe('LightsLayout before the rig read answers', () => {
  it('reads saved and holds every rig write while the rig read is unanswered', async () => {
    jest.mocked(ipcApi.getDmxRig).mockReturnValue(new Promise(() => {}))
    renderPage()
    await screen.findByRole('button', { name: 'New Rig' })
    await act(async () => {})

    expect(pageHasUnsavedChanges()).toBe(false)
    for (const button of rigWriteButtons()) expect(button).toBeDisabled()
  })

  it('offers the rig writes once the rig read answers', async () => {
    renderPage()
    await waitFor(() => {
      for (const button of rigWriteButtons()) expect(button).toBeEnabled()
    })
  })

  it('shows the failure and keeps every rig write held when the read fails', async () => {
    jest.mocked(ipcApi.getDmxRig).mockRejectedValue(new Error('offline'))
    const store = renderPage()
    await waitFor(() => expect(store.get(toastsAtom)).toHaveLength(1))

    expect(store.get(toastsAtom)[0]).toEqual(
      expect.objectContaining({ message: 'Failed to load the rig. offline', type: 'error' }),
    )
    expect(screen.getByText('Could not load the rig.')).toBeInTheDocument()
    expect(pageHasUnsavedChanges()).toBe(false)
    for (const button of rigWriteButtons()) expect(button).toBeDisabled()
    fireEvent.click(screen.getByText('Save Changes'))
    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
  })

  it('keeps every rig write held when the read finds no rig', async () => {
    jest.mocked(ipcApi.getDmxRig).mockResolvedValue(undefined)
    renderPage()
    await waitFor(() => expect(ipcApi.getDmxRig).toHaveBeenCalled())
    await act(async () => {})

    expect(pageHasUnsavedChanges()).toBe(false)
    for (const button of rigWriteButtons()) expect(button).toBeDisabled()
  })
})
