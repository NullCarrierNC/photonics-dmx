/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../../ipcApi'
import { noticesAtom } from '../../hooks/useNotices'
import NoticesPermissionDialog from './NoticesPermissionDialog'

jest.mock(
  '../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

const setNoticesEnabled = jest.mocked(ipcApi.setNoticesEnabled)

function renderAnswered(permissionAnswered: boolean) {
  return renderWithProviders(<NoticesPermissionDialog />, {
    seed: (set) => set(noticesAtom, { enabled: true, permissionAnswered, notices: [] }),
  })
}

beforeEach(() => {
  resetIpcApiMock()
})

describe('NoticesPermissionDialog', () => {
  it('shows nothing once the question is answered', () => {
    renderAnswered(true)

    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asks with the checks ticked and saves a yes', async () => {
    renderAnswered(false)

    expect(screen.getByRole('dialog', { name: 'Notifications' })).toBeInTheDocument()
    expect(screen.getByLabelText('Check for notifications')).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))

    await waitFor(() => expect(setNoticesEnabled).toHaveBeenCalledWith(true))
  })

  it('saves a no', async () => {
    renderAnswered(false)

    fireEvent.click(screen.getByLabelText('Check for notifications'))
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))

    await waitFor(() => expect(setNoticesEnabled).toHaveBeenCalledWith(false))
  })

  it('stays open on Escape', () => {
    renderAnswered(false)

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })

    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('stays open and says so when the answer cannot be saved', async () => {
    setNoticesEnabled.mockResolvedValue({ success: false, error: 'disk full' })
    renderAnswered(false)

    fireEvent.click(screen.getByRole('button', { name: 'OK' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('disk full')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})
