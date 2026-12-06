/**
 * Validation for the website's notice feed. Each item is checked on its own and dropped when any
 * field it carries is missing, of the wrong type or outside its values. Keys the app does not read
 * are left behind.
 */
import semver from 'semver'
import {
  NOTICE_CHANNELS,
  NOTICE_KINDS,
  NOTICE_SEVERITIES,
  type Notice,
  type NoticeImage,
} from '../../shared/notices'
import { isPlainObject } from '../../shared/plainObject'
import { parseExternalLink } from '../externalLinks'

const NOTICE_TITLE_MAX_CHARS = 200
const NOTICE_SUMMARY_MAX_CHARS = 280
const NOTICE_IMAGE_ALT_MAX_CHARS = 200
const NOTICE_YARG_VERSIONS_MAX = 20
const NOTICE_YARG_VERSION_MAX_CHARS = 32
/** Bounds what semver parses for a release version and an appliesTo range. */
const NOTICE_SEMVER_MAX_CHARS = 64

const PHOTONICS_HOST = 'photonics.rocks'
const GITHUB_HOST = 'github.com'
const GITHUB_OWNER_PATH = '/NullCarrierNC'

/** Where production notice images are served from. */
export const NOTICE_IMAGE_BASE = 'https://photonics.rocks/wp-content/uploads/'

const ISO_8601_UTC_OR_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

/**
 * Whether a notice link may open in the browser: an allowed external link on photonics.rocks, or
 * on github.com under the NullCarrierNC owner (matched case-sensitively).
 */
export function isAllowedNoticeLink(raw: string): boolean {
  const url = parseExternalLink(raw)
  if (!url) return false
  if (url.hostname === PHOTONICS_HOST) return true
  return (
    url.hostname === GITHUB_HOST &&
    (url.pathname === GITHUB_OWNER_PATH || url.pathname.startsWith(`${GITHUB_OWNER_PATH}/`))
  )
}

/**
 * Whether an image URL sits under one of the upload folders notices may load images from. The
 * parsed path is compared, so dot segments cannot climb out of the folder.
 */
export function isAllowedNoticeImageUrl(raw: string, bases: readonly string[]): boolean {
  const url = parseUrl(raw)
  if (!url || url.username !== '' || url.password !== '') return false
  return bases.some((baseRaw) => {
    const base = parseUrl(baseRaw)
    return (
      base !== null &&
      url.protocol === base.protocol &&
      url.host === base.host &&
      url.pathname.startsWith(base.pathname)
    )
  })
}

/** Milliseconds since the epoch for an ISO 8601 time with a zone, or null when it is not one. */
export function parseNoticeTime(value: unknown): number | null {
  if (typeof value !== 'string' || !ISO_8601_UTC_OR_OFFSET.test(value)) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

const charCount = (text: string): number => [...text].length

function isTextWithin(value: unknown, maxChars: number): value is string {
  return typeof value === 'string' && value.trim() !== '' && charCount(value) <= maxChars
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0

const isYargVersionList = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= NOTICE_YARG_VERSIONS_MAX &&
  value.every(
    (item) => typeof item === 'string' && charCount(item) <= NOTICE_YARG_VERSION_MAX_CHARS,
  )

const isNoticeTime = (value: unknown): value is string => parseNoticeTime(value) !== null

const isSemverText = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= NOTICE_SEMVER_MAX_CHARS

function validateImage(value: unknown, imageBases: readonly string[]): NoticeImage | null {
  if (!isPlainObject(value)) return null
  const { url, width, height, alt } = value
  if (typeof url !== 'string' || !isAllowedNoticeImageUrl(url, imageBases)) return null
  if (!isPositiveInteger(width) || !isPositiveInteger(height)) return null
  if (typeof alt !== 'string' || charCount(alt) > NOTICE_IMAGE_ALT_MAX_CHARS) return null
  return { url, width, height, alt }
}

/**
 * One feed item as a Notice, or null when it does not fit schema 1. A bad image only loses the
 * image, since the notice reads the same without it.
 */
export function validateNotice(raw: unknown, imageBases: readonly string[]): Notice | null {
  if (!isPlainObject(raw) || raw.schema !== 1) return null
  const { id, kind, channel, severity, title, summary, url, version, appliesTo } = raw
  const { yargVersions, published, expires } = raw

  if (!isPositiveInteger(id)) return null
  if (!isOneOf(NOTICE_KINDS, kind)) return null
  if (!isOneOf(NOTICE_CHANNELS, channel)) return null
  if (!isOneOf(NOTICE_SEVERITIES, severity)) return null
  if (!isTextWithin(title, NOTICE_TITLE_MAX_CHARS)) return null
  if (!isTextWithin(summary, NOTICE_SUMMARY_MAX_CHARS)) return null
  if (url !== null && (typeof url !== 'string' || !isAllowedNoticeLink(url))) return null
  let releaseVersion: string | null = null
  if (kind === 'release') {
    if (!isSemverText(version) || semver.valid(version) === null) return null
    releaseVersion = version
  } else if (version !== null) {
    return null
  }
  if (!isSemverText(appliesTo) || semver.validRange(appliesTo) === null) return null
  if (!isYargVersionList(yargVersions)) return null
  if (!isNoticeTime(published)) return null
  if (expires !== null && !isNoticeTime(expires)) return null
  if (!Object.hasOwn(raw, 'image')) return null

  return {
    schema: 1,
    id,
    kind,
    channel,
    severity,
    title,
    summary,
    url,
    version: releaseVersion,
    appliesTo,
    yargVersions: [...yargVersions],
    published,
    expires,
    image: validateImage(raw.image, imageBases),
  }
}

/**
 * The valid notices in a parsed feed body, newest first by `published`, or null when the body is
 * not an array. A repeated id keeps its first item.
 */
export function parseNoticeFeed(body: unknown, imageBases: readonly string[]): Notice[] | null {
  if (!Array.isArray(body)) return null
  const seen = new Set<number>()
  const notices: Notice[] = []
  for (const item of body) {
    const notice = validateNotice(item, imageBases)
    if (notice && !seen.has(notice.id)) {
      seen.add(notice.id)
      notices.push(notice)
    }
  }
  return notices.sort(
    (a, b) => (parseNoticeTime(b.published) ?? 0) - (parseNoticeTime(a.published) ?? 0),
  )
}
