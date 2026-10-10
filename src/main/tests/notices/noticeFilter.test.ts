import { describe, expect, it } from '@jest/globals'
import semver from 'semver'
import { validateNotice } from '../../notices/noticeFeed'
import { nextNoticeChange, noticeApplies, type NoticeAudience } from '../../notices/noticeFilter'
import type { Notice } from '../../../shared/notices'
import { feedItem, IMAGE_BASES, releaseItem } from '../helpers/noticeFeed'

const NOW = Date.parse('2026-10-10T00:00:00Z')

function notice(item: Record<string, unknown>): Notice {
  const valid = validateNotice(item, IMAGE_BASES)
  if (!valid) throw new Error('fixture failed validation')
  return valid
}

const audience = (appVersion: string): NoticeAudience => ({ appVersion, channel: 'public' })

describe('version ordering', () => {
  it('orders prereleases before their release', () => {
    expect(semver.lt('0.8.0-beta.1', '0.8.0-beta.2')).toBe(true)
    expect(semver.lt('0.8.0-beta.2', '0.8.0')).toBe(true)
  })
})

describe('noticeApplies', () => {
  it('shows an advisory for <0.8.1 to a 0.8.1 prerelease', () => {
    const advisory = notice(feedItem({ kind: 'advisory', appliesTo: '<0.8.1' }))

    expect(noticeApplies(advisory, audience('0.8.1-beta.1'), NOW)).toBe(true)
    expect(noticeApplies(advisory, audience('0.8.1'), NOW)).toBe(false)
  })

  it('shows a * notice to every version, prereleases included', () => {
    const news = notice(feedItem({ appliesTo: '*' }))

    expect(noticeApplies(news, audience('0.7.0-alpha.7'), NOW)).toBe(true)
    expect(noticeApplies(news, audience('2.0.0'), NOW)).toBe(true)
  })

  it('hides a release that is not newer than the running version', () => {
    const release = notice(releaseItem({ appliesTo: '*' }))

    expect(noticeApplies(release, audience('0.8.0'), NOW)).toBe(true)
    expect(noticeApplies(release, audience('0.8.1-beta.2'), NOW)).toBe(true)
    expect(noticeApplies(release, audience('0.8.1'), NOW)).toBe(false)
    expect(noticeApplies(release, audience('0.9.0'), NOW)).toBe(false)
  })

  it('shows all and public notices and skips laser ones on the public build', () => {
    const forChannel = (channel: string): boolean =>
      noticeApplies(notice(feedItem({ channel })), audience('0.8.0'), NOW)

    expect(forChannel('all')).toBe(true)
    expect(forChannel('public')).toBe(true)
    expect(forChannel('laser')).toBe(false)
  })

  it('shows laser notices and skips public ones on a laser build', () => {
    const laser: NoticeAudience = { appVersion: '0.8.0', channel: 'laser' }

    expect(noticeApplies(notice(feedItem({ channel: 'laser' })), laser, NOW)).toBe(true)
    expect(noticeApplies(notice(feedItem({ channel: 'public' })), laser, NOW)).toBe(false)
  })

  it('waits for the published time', () => {
    const scheduled = notice(feedItem({ published: '2026-10-10T00:00:01Z' }))

    expect(noticeApplies(scheduled, audience('0.8.0'), NOW)).toBe(false)
    expect(noticeApplies(scheduled, audience('0.8.0'), NOW + 1000)).toBe(true)
  })

  it('hides a notice from its expiry on', () => {
    const expiring = notice(feedItem({ expires: '2026-10-10T00:00:00Z' }))

    expect(noticeApplies(expiring, audience('0.8.0'), NOW - 1)).toBe(true)
    expect(noticeApplies(expiring, audience('0.8.0'), NOW)).toBe(false)
  })

  it('compares times across zones', () => {
    const expiring = notice(feedItem({ expires: '2026-10-10T02:00:00+02:00' }))

    expect(noticeApplies(expiring, audience('0.8.0'), NOW)).toBe(false)
  })
})

describe('nextNoticeChange', () => {
  const public080 = audience('0.8.0')

  it('finds the nearest future published or expires time', () => {
    const notices = [
      notice(feedItem({ id: 1, expires: '2026-10-12T00:00:00Z' })),
      notice(feedItem({ id: 2, published: '2026-10-11T00:00:00Z' })),
      notice(feedItem({ id: 3, published: '2026-10-09T00:00:00Z' })),
    ]

    expect(nextNoticeChange(notices, public080, NOW)).toBe(Date.parse('2026-10-11T00:00:00Z'))
  })

  it('skips times that have passed and notices for another build', () => {
    const notices = [
      notice(feedItem({ id: 1, expires: '2026-10-09T00:00:00Z' })),
      notice(feedItem({ id: 2, channel: 'laser', expires: '2026-10-11T00:00:00Z' })),
      notice(feedItem({ id: 3, appliesTo: '<0.8.0', expires: '2026-10-11T00:00:00Z' })),
    ]

    expect(nextNoticeChange(notices, public080, NOW)).toBeNull()
  })

  it('counts an expiry at the current time as passed', () => {
    const expiring = notice(feedItem({ expires: '2026-10-10T00:00:00Z' }))

    expect(nextNoticeChange([expiring], public080, NOW)).toBeNull()
    expect(nextNoticeChange([expiring], public080, NOW - 1)).toBe(NOW)
  })
})
