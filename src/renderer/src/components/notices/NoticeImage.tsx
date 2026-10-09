import React, { useEffect, useState } from 'react'
import { FiFileText, FiPackage, FiAlertTriangle } from 'react-icons/fi'
import { getNoticeImage } from '../../ipcApi'
import type { NoticeView } from '../../../../shared/notices'
import { createLogger } from '../../../../shared/logger'

const log = createLogger('NoticeImage')

const KIND_ICON: Record<NoticeView['kind'], React.ComponentType<{ className?: string }>> = {
  release: FiPackage,
  advisory: FiAlertTriangle,
  news: FiFileText,
}

const THUMBNAIL = 'w-16 h-10 shrink-0 rounded-sm'

/** A notification's image as a data URL from main: undefined while it loads, null without one. */
function useNoticeImage(notice: NoticeView): string | null | undefined {
  const [src, setSrc] = useState<string | null | undefined>(notice.image ? undefined : null)

  useEffect(() => {
    if (!notice.image) return
    let current = true
    getNoticeImage(notice.id).then(
      (dataUrl) => {
        if (current) setSrc(dataUrl)
      },
      (error: unknown) => {
        log.error(`Failed to load the image for notice ${notice.id}:`, error)
        if (current) setSrc(null)
      },
    )
    return () => {
      current = false
    }
  }, [notice.id, notice.image])

  return src
}

/** A small image for the notifications table, or an icon for the kind when there is none. */
export const NoticeThumbnail: React.FC<{ notice: NoticeView }> = ({ notice }) => {
  const src = useNoticeImage(notice)
  if (src) {
    return <img src={src} alt={notice.image?.alt ?? ''} className={`${THUMBNAIL} object-cover`} />
  }
  const Icon = KIND_ICON[notice.kind]
  return (
    <span
      className={`${THUMBNAIL} flex items-center justify-center bg-gray-300 dark:bg-gray-700 text-gray-600 dark:text-gray-300`}
      aria-hidden="true">
      <Icon className="text-xl" />
    </span>
  )
}

/**
 * A notification's image at full width. Its space is held while it loads, and the notification
 * reads on without it when it cannot be shown.
 */
export const NoticeImage: React.FC<{ notice: NoticeView }> = ({ notice }) => {
  const src = useNoticeImage(notice)
  const image = notice.image
  if (!image || src === null) {
    return null
  }

  const aspectRatio = `${image.width} / ${image.height}`
  if (src === undefined) {
    return (
      <div
        className="w-full rounded-sm bg-gray-200 dark:bg-gray-700"
        style={{ aspectRatio }}
        aria-hidden="true"
      />
    )
  }
  return (
    <img
      src={src}
      alt={image.alt}
      width={image.width}
      height={image.height}
      className="w-full h-auto rounded-sm"
      style={{ aspectRatio }}
    />
  )
}
