import React, { useState } from 'react'
import { useAtomValue } from 'jotai'
import { noticesAtom, useCheckForNotices } from '../hooks/useNotices'
import { NoticeThumbnail } from '../components/notices/NoticeImage'
import NotificationModal, { noticeDate } from '../components/notices/NotificationModal'
import { markNotificationRead } from '../components/notices/noticeActions'
import { SEVERITY_DOT } from '../components/notices/noticeSeverity'

/**
 * Every notification for this build, newest first. Opening one shows it in full and marks it read.
 */
const Notifications: React.FC = () => {
  const { enabled, notices } = useAtomValue(noticesAtom)
  const { check, checking } = useCheckForNotices()
  const [openId, setOpenId] = useState<number | null>(null)
  const open = notices.find((notice) => notice.id === openId) ?? null

  const show = (id: number, read: boolean): void => {
    setOpenId(id)
    if (!read) void markNotificationRead(id)
  }

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-xl font-bold text-gray-800 dark:text-gray-200">Latest Notifications</h2>
        <button
          type="button"
          onClick={() => void check()}
          disabled={checking}
          className="px-4 py-2 rounded-sm bg-blue-500 text-white hover:bg-blue-600 disabled:opacity-50">
          {checking ? 'Checking...' : 'Check for updates'}
        </button>
      </div>
      {!enabled ? (
        <p className="text-sm text-gray-700 dark:text-gray-300">
          Notifications are turned off in Preferences.
        </p>
      ) : notices.length === 0 ? (
        <p className="text-sm text-gray-700 dark:text-gray-300">No notifications right now.</p>
      ) : (
        <table className="w-full bg-white dark:bg-gray-900 rounded-lg shadow-md overflow-hidden">
          <thead className="text-left text-xs uppercase tracking-wide text-gray-600 dark:text-gray-400">
            <tr>
              <th scope="col" className="p-3 w-20">
                <span className="sr-only">Image</span>
              </th>
              <th scope="col" className="p-3">
                Title
              </th>
              <th scope="col" className="p-3 w-32">
                Date
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-gray-700">
            {notices.map((notice) => (
              <tr key={notice.id}>
                <td className="p-3">
                  <button
                    type="button"
                    onClick={() => show(notice.id, notice.read)}
                    aria-label={`Open ${notice.title}`}
                    tabIndex={-1}>
                    <NoticeThumbnail notice={notice} />
                  </button>
                </td>
                <td className="p-3">
                  <button
                    type="button"
                    onClick={() => show(notice.id, notice.read)}
                    className={`flex items-center gap-2 text-left hover:underline ${
                      notice.read
                        ? 'text-gray-500 dark:text-gray-400'
                        : 'font-semibold text-gray-900 dark:text-white'
                    }`}>
                    {!notice.read && (
                      <>
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${SEVERITY_DOT[notice.severity]}`}
                          aria-hidden="true"
                        />
                        <span className="sr-only">Unread: </span>
                      </>
                    )}
                    {notice.title}
                  </button>
                </td>
                <td className="p-3 text-sm text-gray-600 dark:text-gray-400">
                  <time dateTime={notice.published}>{noticeDate(notice)}</time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && <NotificationModal notice={open} onClose={() => setOpenId(null)} />}
    </div>
  )
}

export default Notifications
