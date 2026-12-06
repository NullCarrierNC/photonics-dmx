/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useAtomValue } from 'jotai'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { ipcApiMock, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { FixtureTypes, type RgbFixture } from '../../../photonics-dmx/types'
import { currentPageAtom, myDmxLightsAtom } from '../atoms'
import { Pages } from '../types'
import { toastsAtom } from '../hooks/useToast'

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
import ConfirmModalHost from '../components/ConfirmModalHost'
import { useNoticesSync } from '../hooks/useNotices'

function Window() {
  useNoticesSync()
  const page = useAtomValue(currentPageAtom)
  return page === Pages.DmxSetup ? <LightTemplates /> : <p>{`page:${page}`}</p>
}

const light: RgbFixture = {
  id: 'light-1',
  position: 0,
  fixture: FixtureTypes.RGB,
  label: 'PAR',
  name: 'Front PAR',
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
}

async function editLightThenCheckForUpdates() {
  const rendered = renderWithProviders(
    <>
      <Window />
      <ConfirmModalHost />
    </>,
    {
      seed: (set) => {
        set(currentPageAtom, Pages.DmxSetup)
        set(myDmxLightsAtom, [light])
      },
    },
  )
  await waitFor(() => expect(ipcApiMock.getNotices).toHaveBeenCalled())
  fireEvent.click(screen.getByText('Front PAR'))
  const editor = screen.getByRole('dialog')
  fireEvent.change(within(editor).getByDisplayValue('Front PAR'), {
    target: { value: 'Renamed PAR' },
  })
  await act(async () => emitIpc(RENDERER_RECEIVE.NOTICES_OPEN_PAGE, undefined))
  return rendered.store
}

beforeEach(() => {
  resetIpcApiMock()
})

afterEach(() => {
  resetIpcListenerStub()
})

describe('Help, Check for Updates from Light Templates with an edited light open', () => {
  it('asks first, and staying keeps the edit and checks nothing', async () => {
    const store = await editLightThenCheckForUpdates()

    const prompt = screen.getByRole('alertdialog', { name: 'Unsaved changes' })
    await act(async () => fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' })))

    expect(store.get(currentPageAtom)).toBe(Pages.DmxSetup)
    expect(screen.getByDisplayValue('Renamed PAR')).toBeInTheDocument()
    expect(store.get(toastsAtom)).toEqual([])
    expect(ipcApiMock.checkForNotices).not.toHaveBeenCalled()
  })

  it('checks once the user leaves for the Notifications page', async () => {
    const store = await editLightThenCheckForUpdates()

    const prompt = screen.getByRole('alertdialog', { name: 'Unsaved changes' })
    await act(async () =>
      fireEvent.click(within(prompt).getByRole('button', { name: 'Discard changes' })),
    )

    expect(store.get(currentPageAtom)).toBe(Pages.Notifications)
    await waitFor(() =>
      expect(store.get(toastsAtom).map((toast) => toast.message)).toEqual([
        "You're up to date. No new notifications.",
      ]),
    )
    expect(store.get(myDmxLightsAtom)[0].name).toBe('Front PAR')
  })
})
