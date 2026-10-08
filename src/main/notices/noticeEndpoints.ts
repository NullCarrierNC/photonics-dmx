import { NOTICE_IMAGE_BASE } from './noticeFeed'

export const NOTICE_FEED_URL = 'https://photonics.rocks/wp-json/wp/v2/photonics_notice'

/** Points a development build at another feed, such as a local copy of the website. */
const NOTICE_FEED_URL_ENV = 'PHOTONICS_NOTICES_URL'

export interface NoticeEndpoints {
  feedUrl: string
  imageBases: string[]
}

/**
 * The feed and image folders a build reads. A packaged build always reads photonics.rocks. A
 * development build may name another http(s) feed, whose site's upload folder then serves images
 * too.
 */
export function resolveNoticeEndpoints(
  isPackaged: boolean,
  env: Readonly<Record<string, string | undefined>>,
): NoticeEndpoints {
  const production = { feedUrl: NOTICE_FEED_URL, imageBases: [NOTICE_IMAGE_BASE] }
  const override = env[NOTICE_FEED_URL_ENV]
  if (isPackaged || !override) return production
  let url: URL
  try {
    url = new URL(override)
  } catch {
    return production
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return production
  return {
    feedUrl: url.href,
    imageBases: [NOTICE_IMAGE_BASE, `${url.origin}/wp-content/uploads/`],
  }
}
