import React, { useId } from 'react'
import Modal from '../Modal'
import { NoticeImage } from './NoticeImage'
import { useOpenNoticeLink } from './noticeActions'
import type { NoticeView } from '../../../../shared/notices'

const KIND_LABEL: Record<NoticeView['kind'], string> = {
  release: 'Release',
  advisory: 'Advisory',
  news: 'News',
}

const SEVERITY_CHIP: Partial<Record<NoticeView['severity'], string>> = {
  critical: 'bg-red-600 text-white',
  warning: 'bg-amber-400 text-gray-900',
}

export const noticeDate = (notice: NoticeView): string =>
  new Date(notice.published).toLocaleDateString()

/** One notification laid out in full: its kind, date, image, summary and link. */
const NotificationModal: React.FC<{ notice: NoticeView; onClose: () => void }> = ({
  notice,
  onClose,
}) => {
  const openLink = useOpenNoticeLink()
  const titleId = useId()
  const chip = SEVERITY_CHIP[notice.severity]

  return (
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      panelClassName="bg-white dark:bg-gray-800 p-6 rounded-lg shadow-xl w-full max-w-2xl mx-4 max-h-[85vh] overflow-y-auto space-y-3">
      <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400">
        <span className="font-semibold uppercase tracking-wide">{KIND_LABEL[notice.kind]}</span>
        {chip && (
          <span className={`px-2 py-0.5 rounded-sm font-semibold capitalize ${chip}`}>
            {notice.severity}
          </span>
        )}
        <time dateTime={notice.published}>{noticeDate(notice)}</time>
      </div>
      <h2 id={titleId} className="text-xl font-bold text-gray-900 dark:text-gray-100">
        {notice.title}
      </h2>
      <NoticeImage notice={notice} />
      <p className="text-sm whitespace-pre-line text-gray-700 dark:text-gray-300">
        {notice.summary}
      </p>
      <div className="flex justify-end gap-3 pt-2">
        {notice.linkHost && (
          <button
            type="button"
            onClick={() => void openLink(notice.id)}
            className="px-4 py-2 rounded-sm bg-blue-500 text-white hover:bg-blue-600">
            Open {notice.linkHost}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 bg-gray-400 text-white rounded-sm hover:bg-gray-500">
          Close
        </button>
      </div>
    </Modal>
  )
}

export default NotificationModal
