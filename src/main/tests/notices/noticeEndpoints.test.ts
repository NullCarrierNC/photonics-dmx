import { describe, expect, it } from '@jest/globals'
import { NOTICE_FEED_URL, resolveNoticeEndpoints } from '../../notices/noticeEndpoints'
import { NOTICE_IMAGE_BASE } from '../../notices/noticeFeed'

const DEV_FEED = 'http://photonics2.local/wp-json/wp/v2/photonics_notice'

describe('resolveNoticeEndpoints', () => {
  it('reads photonics.rocks by default', () => {
    expect(resolveNoticeEndpoints(false, {})).toEqual({
      feedUrl: NOTICE_FEED_URL,
      imageBases: [NOTICE_IMAGE_BASE],
    })
  })

  it('lets a development build read another feed and load images from its site', () => {
    expect(resolveNoticeEndpoints(false, { PHOTONICS_NOTICES_URL: DEV_FEED })).toEqual({
      feedUrl: DEV_FEED,
      imageBases: [NOTICE_IMAGE_BASE, 'http://photonics2.local/wp-content/uploads/'],
    })
  })

  it('ignores the override in a packaged build', () => {
    expect(resolveNoticeEndpoints(true, { PHOTONICS_NOTICES_URL: DEV_FEED }).feedUrl).toBe(
      NOTICE_FEED_URL,
    )
  })

  it('ignores an override that is not an http(s) URL', () => {
    expect(resolveNoticeEndpoints(false, { PHOTONICS_NOTICES_URL: 'file:///etc/passwd' })).toEqual(
      resolveNoticeEndpoints(false, {}),
    )
    expect(resolveNoticeEndpoints(false, { PHOTONICS_NOTICES_URL: 'nope' }).feedUrl).toBe(
      NOTICE_FEED_URL,
    )
  })
})
