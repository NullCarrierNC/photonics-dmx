import React from 'react'
import { useAtomValue } from 'jotai'
import { FiBell } from 'react-icons/fi'
import { Pages } from '../../types'
import { noticesAtom } from '../../hooks/useNotices'
import { useGuardedNavigate } from '../../hooks/useGuardedNavigate'
import { mostSevereUnread, SEVERITY_DOT } from './noticeSeverity'

const SEVERITY_LABEL = { critical: 'critical', warning: 'warning', info: 'new' } as const

/**
 * The header's way to the Notifications page. White while everything is read, with a dot in the
 * colour of the most severe unread notification, and red throughout for an unread critical one.
 */
const NotificationBell: React.FC = () => {
  const { notices } = useAtomValue(noticesAtom)
  const navigate = useGuardedNavigate()
  const unread = mostSevereUnread(notices)

  return (
    <button
      type="button"
      onClick={() => void navigate(Pages.Notifications)}
      className="relative flex items-center justify-center shrink-0 w-12 hover:opacity-80 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500"
      aria-label={unread ? `Notifications, ${SEVERITY_LABEL[unread]} unread` : 'Notifications'}>
      <FiBell size={32} className={unread === 'critical' ? 'text-red-500' : 'text-white'} />
      {unread && (
        <span
          data-testid="notification-dot"
          className={`absolute top-0 right-2 h-3 w-3 rounded-full ring-2 ring-gray-800 dark:ring-gray-950 ${SEVERITY_DOT[unread]}`}
        />
      )}
    </button>
  )
}

export default NotificationBell
