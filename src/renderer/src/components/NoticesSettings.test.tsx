/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import * as ipcApi from '../ipcApi'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { ipcApiMock, refused, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { noticesAtom } from '../hooks/useNotices'
import NoticesSettings from './NoticesSettings'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

const LABEL = 'Check for notifications'

function renderWith(enabled: boolean) {
  renderWithProviders(<NoticesSettings />, {
    seed: (set) => set(noticesAtom, { enabled, permissionAnswered: true, notices: [] }),
  })
}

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
