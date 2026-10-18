/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import * as ipcApi from '../ipcApi'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { ipcApiMock, refused, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { noticesAtom, noticesLoadAtom, useNoticesSync } from '../hooks/useNotices'
import type { NoticesSnapshot } from '../../../shared/notices'
import NoticesSettings from './NoticesSettings'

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

const LABEL = 'Check for notifications'
const NOT_LOADED = 'Could not load this setting.'
const STORED: NoticesSnapshot = { enabled: true, permissionAnswered: true, notices: [] }

/** The main window's notices sync, which reads the snapshot once. */
function Sync() {
  useNoticesSync()
  return null
}

/** A read that answers when the test says. */
function deferredRead(): { answer: () => void } {
  const read = { answer: () => {} }
  jest
    .mocked(ipcApi.getNotices)
    .mockImplementationOnce(() => new Promise((resolve) => (read.answer = () => resolve(STORED))))
  return read
}

function renderWith(enabled: boolean) {
  renderWithProviders(<NoticesSettings />, {
    seed: (set) => {
      set(noticesAtom, { enabled, permissionAnswered: true, notices: [] })
      set(noticesLoadAtom, 'loaded')
    },
  })
}

describe('NoticesSettings before the notices have loaded', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('leaves the setting unticked and disabled while the first read is pending', async () => {
    const read = deferredRead()
    renderWithProviders(
      <>
        <Sync />
        <NoticesSettings />
      </>,
    )

    expect(screen.getByLabelText(LABEL)).not.toBeChecked()
    expect(screen.getByLabelText(LABEL)).toBeDisabled()
    await act(async () => read.answer())

    expect(screen.getByLabelText(LABEL)).toBeChecked()
    expect(screen.getByLabelText(LABEL)).toBeEnabled()
  })

  it('leaves the setting unticked and disabled, and says so, when the read fails', async () => {
    jest.mocked(ipcApi.getNotices).mockRejectedValue(new Error('read failed'))
    renderWithProviders(
      <>
        <Sync />
        <NoticesSettings />
      </>,
    )

    expect(await screen.findByText(NOT_LOADED)).toBeInTheDocument()
    expect(screen.getByLabelText(LABEL)).not.toBeChecked()
    expect(screen.getByLabelText(LABEL)).toBeDisabled()
  })

  it('shows the stored answer once a later read lands', async () => {
    jest.mocked(ipcApi.getNotices).mockRejectedValueOnce(new Error('read failed'))
    const { store } = renderWithProviders(<Sync />)
    await waitFor(() => expect(ipcApi.getNotices).toHaveBeenCalledTimes(1))
    await act(async () => {})
    const read = deferredRead()

    renderWithProviders(<NoticesSettings />, { store })
    expect(screen.getByLabelText(LABEL)).not.toBeChecked()
    expect(screen.getByLabelText(LABEL)).toBeDisabled()
    await act(async () => read.answer())

    expect(screen.getByLabelText(LABEL)).toBeChecked()
    expect(screen.getByLabelText(LABEL)).toBeEnabled()
    expect(screen.queryByText(NOT_LOADED)).toBeNull()
  })
})

describe('NoticesSettings', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('shows whether notices are on', () => {
    renderWith(false)

    expect(screen.getByLabelText(LABEL)).not.toBeChecked()
  })

  it('turns notices off through main', async () => {
    renderWith(true)

    fireEvent.click(screen.getByLabelText(LABEL))

    await waitFor(() => expect(ipcApiMock.setNoticesEnabled).toHaveBeenCalledWith(false))
    await waitFor(() => expect(screen.getByLabelText(LABEL)).toBeEnabled())
  })

  it('says so when main refuses the change', async () => {
    jest.mocked(ipcApi.setNoticesEnabled).mockResolvedValue(refused('read only'))
    renderWith(true)

    fireEvent.click(screen.getByLabelText(LABEL))

    expect(await screen.findByRole('alert')).toHaveTextContent('read only')
  })
})
