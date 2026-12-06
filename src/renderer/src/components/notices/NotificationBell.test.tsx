/** @jest-environment jsdom */
import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { noticeView } from '@renderer/tests/helpers/noticeViews'
import type { NoticeView } from '../../../../shared/notices'
import { confirmRequestAtom, currentPageAtom } from '../../atoms'
import { Pages } from '../../types'
import { noticesAtom } from '../../hooks/useNotices'
import { useUnloadGuard } from '../../hooks/useUnloadGuard'
import NotificationBell from './NotificationBell'
import { mostSevereUnread } from './noticeSeverity'

jest.mock(
  '../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

function UnsavedEdits(): null {
  useUnloadGuard(true)
  return null
}

function renderWith(notices: NoticeView[]) {
  return renderWithProviders(<NotificationBell />, {
    seed: (set) => {
      set(noticesAtom, { enabled: true, permissionAnswered: true, notices })
      set(currentPageAtom, Pages.Status)
    },
  }).store
}

const info = noticeView({ id: 1, severity: 'info' })
const warning = noticeView({ id: 2, severity: 'warning' })
const critical = noticeView({ id: 3, severity: 'critical' })

describe('mostSevereUnread', () => {
  it('names the most severe unread notification', () => {
    expect(mostSevereUnread([info, warning])).toBe('warning')
    expect(mostSevereUnread([info, critical, warning])).toBe('critical')
  })

  it('leaves read notifications out', () => {
    expect(mostSevereUnread([{ ...critical, read: true }, info])).toBe('info')
    expect(mostSevereUnread([{ ...info, read: true }])).toBeNull()
  })
})

describe('NotificationBell', () => {
  it('shows a white bell with no dot when everything is read', () => {
    renderWith([{ ...warning, read: true }])

    expect(screen.getByRole('button', { name: 'Notifications' })).toBeInTheDocument()
    expect(screen.queryByTestId('notification-dot')).not.toBeInTheDocument()
  })

  it('adds a dot in the colour of the most severe unread notification', () => {
    renderWith([info, warning])

    expect(screen.getByTestId('notification-dot')).toHaveClass('bg-amber-400')
    expect(
      screen.getByRole('button', { name: 'Notifications, warning unread' }),
    ).toBeInTheDocument()
  })

  it('turns red for an unread critical notification', () => {
    const { container } = renderWithProviders(<NotificationBell />, {
      seed: (set) =>
        set(noticesAtom, { enabled: true, permissionAnswered: true, notices: [info, critical] }),
    })

    expect(screen.getByTestId('notification-dot')).toHaveClass('bg-red-500')
    expect(container.querySelector('svg')).toHaveClass('text-red-500')
  })

  it('asks before leaving unsaved DMX Setup edits', () => {
    const { store } = renderWithProviders(
      <>
        <UnsavedEdits />
        <NotificationBell />
      </>,
      { seed: (set) => set(currentPageAtom, Pages.DmxSetup) },
    )

    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))

    expect(store.get(confirmRequestAtom)?.title).toBe('Unsaved changes')
    expect(store.get(currentPageAtom)).toBe(Pages.DmxSetup)
  })

  it('rings the bell on keyboard focus only', () => {
    renderWith([])
    const bell = screen.getByRole('button', { name: 'Notifications' })
    expect(bell).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-blue-500')
    expect(bell).not.toHaveClass('focus:ring-2')
  })

  it('opens the Notifications page', () => {
    const store = renderWith([])

    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))

    expect(store.get(currentPageAtom)).toBe(Pages.Notifications)
  })
})
