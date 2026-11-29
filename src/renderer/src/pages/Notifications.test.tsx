/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import * as ipcApi from '../ipcApi'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { ipcApiMock, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { noticeView } from '@renderer/tests/helpers/noticeViews'
import type { NoticesSnapshot } from '../../../shared/notices'
import { noticesAtom } from '../hooks/useNotices'
import { toastsAtom } from '../hooks/useToast'
import Notifications from './Notifications'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

function renderWith(snapshot: NoticesSnapshot) {
  return renderWithProviders(<Notifications />, {
    seed: (set) => set(noticesAtom, snapshot),
  }).store
}

const withImage = noticeView({
  id: 740,
  title: 'New DMX loop',
  summary: 'Line one\nLine two',
  image: { width: 1024, height: 576, alt: 'A DMX loop' },
  linkHost: 'photonics.rocks',
})
const read = noticeView({ id: 716, title: 'Old news', read: true })

const rows = (): HTMLElement[] => within(screen.getByRole('table')).getAllByRole('row').slice(1)

describe('Notifications', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('lists every notification in the order main gives, with its title and date', () => {
    renderWith({ enabled: true, permissionAnswered: true, notices: [withImage, read] })

    expect(rows().map((row) => within(row).getAllByRole('button').at(-1)?.textContent)).toEqual([
      'Unread: New DMX loop',
      'Old news',
    ])
    expect(
      within(rows()[0]).getByText(new Date(withImage.published).toLocaleDateString()),
    ).toBeInTheDocument()
  })

  it('shows unread titles bright and read titles grey', () => {
    renderWith({ enabled: true, permissionAnswered: true, notices: [withImage, read] })

    expect(screen.getByRole('button', { name: 'Unread: New DMX loop' })).toHaveClass(
      'dark:text-white',
    )
    expect(screen.getByRole('button', { name: 'Old news' })).toHaveClass('text-gray-500')
  })

  it('shows a thumbnail through main, or an icon for the kind without an image', async () => {
    jest.mocked(ipcApi.getNoticeImage).mockResolvedValue('data:image/png;base64,AA==')
    renderWith({ enabled: true, permissionAnswered: true, notices: [withImage, read] })

    expect(await within(rows()[0]).findByRole('img', { name: 'A DMX loop' })).toHaveAttribute(
      'src',
      'data:image/png;base64,AA==',
    )
    expect(within(rows()[1]).queryByRole('img')).not.toBeInTheDocument()
    expect(ipcApiMock.getNoticeImage).toHaveBeenCalledWith(740)
    expect(ipcApiMock.getNoticeImage).not.toHaveBeenCalledWith(716)
  })

  it('opens an unread notification in full from its title and marks it read', async () => {
    renderWith({ enabled: true, permissionAnswered: true, notices: [withImage] })

    fireEvent.click(screen.getByRole('button', { name: 'Unread: New DMX loop' }))

    const dialog = screen.getByRole('dialog', { name: 'New DMX loop' })
    expect(within(dialog).getByText(/Line one/)).toHaveClass('whitespace-pre-line')
    await waitFor(() => expect(ipcApiMock.markNoticeRead).toHaveBeenCalledWith(740))
  })

  it('opens a notification from its image too', () => {
    renderWith({ enabled: true, permissionAnswered: true, notices: [withImage] })

    fireEvent.click(screen.getByRole('button', { name: 'Open New DMX loop' }))

    expect(screen.getByRole('dialog', { name: 'New DMX loop' })).toBeInTheDocument()
  })

  it('opens a read notification without marking it again', () => {
    renderWith({ enabled: true, permissionAnswered: true, notices: [read] })

    fireEvent.click(screen.getByRole('button', { name: 'Old news' }))

    expect(screen.getByRole('dialog', { name: 'Old news' })).toBeInTheDocument()
    expect(ipcApiMock.markNoticeRead).not.toHaveBeenCalled()
  })

  it('opens the link from the full notification, and closes it', async () => {
    renderWith({ enabled: true, permissionAnswered: true, notices: [withImage] })
    fireEvent.click(screen.getByRole('button', { name: 'Unread: New DMX loop' }))

    fireEvent.click(screen.getByRole('button', { name: 'Open photonics.rocks' }))
    await waitFor(() => expect(ipcApiMock.openNoticeLink).toHaveBeenCalledWith(740))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('checks for updates and reports the result in a toast', async () => {
    jest.mocked(ipcApi.checkForNotices).mockResolvedValue({ outcome: 'new', count: 1 })
    const store = renderWith({ enabled: true, permissionAnswered: true, notices: [] })

    fireEvent.click(screen.getByRole('button', { name: 'Check for Updates' }))

    await waitFor(() =>
      expect(store.get(toastsAtom).map((toast) => toast.message)).toEqual(['1 new notification']),
    )
  })

  it('titles the list beside its check for updates', () => {
    renderWith({ enabled: true, permissionAnswered: true, notices: [] })

    expect(screen.getByRole('heading', { name: 'Latest Notifications' })).toBeInTheDocument()
  })

  it('says when there are no notifications', () => {
    renderWith({ enabled: true, permissionAnswered: true, notices: [] })

    expect(screen.getByText('No notifications right now.')).toBeInTheDocument()
  })

  it('says when notifications are turned off', () => {
    renderWith({ enabled: false, permissionAnswered: true, notices: [] })

    expect(screen.getByText('Notifications are turned off in Preferences.')).toBeInTheDocument()
  })
})
