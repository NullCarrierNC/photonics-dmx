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

/**
 * Whether a notice is for this build's channel and version and is live at `nowMs`. Prereleases
 * match ranges like `<0.8.1`, so a beta hears about the release it leads up to. A release notice
 * also needs a version above the running one.
 */
export function noticeApplies(notice: Notice, audience: NoticeAudience, nowMs: number): boolean {
  if (notice.channel !== 'all' && notice.channel !== audience.channel) return false
  if (!semver.satisfies(audience.appVersion, notice.appliesTo, { includePrerelease: true })) {
    return false
  }
  if (
    notice.kind === 'release' &&
    !(notice.version && semver.gt(notice.version, audience.appVersion))
  ) {
    return false
  }
  const published = parseNoticeTime(notice.published)
  if (published === null || published > nowMs) return false
  const expires = notice.expires === null ? Infinity : parseNoticeTime(notice.expires) ?? -Infinity
  return nowMs < expires
}
