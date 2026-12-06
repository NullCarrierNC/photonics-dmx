/**
 * Which notices apply to this build.
 */
import semver from 'semver'
import type { Notice, NoticeChannel } from '../../shared/notices'
import { parseNoticeTime } from './noticeFeed'

export interface NoticeAudience {
  appVersion: string
  channel: Exclude<NoticeChannel, 'all'>
}

/** Whether a notice is for this build's channel and version, whatever the time. */
function isForAudience(notice: Notice, audience: NoticeAudience): boolean {
  if (notice.channel !== 'all' && notice.channel !== audience.channel) return false
  if (!semver.satisfies(audience.appVersion, notice.appliesTo, { includePrerelease: true })) {
    return false
  }
  return (
    notice.kind !== 'release' ||
    Boolean(notice.version && semver.gt(notice.version, audience.appVersion))
  )
}

/**
 * Whether a notice is for this build's channel and version and is live at `nowMs`. Prereleases
 * match ranges like `<0.8.1`, so a beta hears about the release it leads up to. A release notice
 * also needs a version above the running one.
 */
export function noticeApplies(notice: Notice, audience: NoticeAudience, nowMs: number): boolean {
  if (!isForAudience(notice, audience)) return false
  const published = parseNoticeTime(notice.published)
  if (published === null || published > nowMs) return false
  const expires = notice.expires === null ? Infinity : parseNoticeTime(notice.expires) ?? -Infinity
  return nowMs < expires
}

/**
 * The first time after `nowMs` at which a notice for this build is published or expires, so
 * starts or stops applying, or null when none will.
 */
export function nextNoticeChange(
  notices: readonly Notice[],
  audience: NoticeAudience,
  nowMs: number,
): number | null {
  let next: number | null = null
  for (const notice of notices) {
    if (!isForAudience(notice, audience)) continue
    const times = [notice.published, notice.expires].map(parseNoticeTime)
    for (const time of times) {
      if (time !== null && time > nowMs && (next === null || time < next)) next = time
    }
  }
  return next
}
