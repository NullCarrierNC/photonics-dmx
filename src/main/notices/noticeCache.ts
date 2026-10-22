/**
 * The last good notice feed and its images on disk, so notices still show with no network.
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Notice } from '../../shared/notices'
import { writeFileAtomic } from '../../photonics-dmx/helpers/atomicFileWrite'
import { isPlainObject } from '../../shared/plainObject'
import { parseStoredJson } from '../../shared/storedJson'
import { validateNotice } from './noticeFeed'

export const NOTICE_CACHE_FILE = 'notices-cache.json'
export const NOTICE_IMAGE_DIR = 'notices-images'

/** The image types a notice may carry, by Content-Type, with the extension each is cached under. */
export const NOTICE_IMAGE_TYPES: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

export interface CachedNoticeFeed {
  fetchedAt: string | null
  items: Notice[]
}

const EMPTY_FEED: CachedNoticeFeed = { fetchedAt: null, items: [] }

/**
 * The cached feed, with each item validated again as it would be from the network. A missing or
 * unreadable file reads as an empty feed.
 */
export async function readNoticeCache(
  dir: string,
  imageBases: readonly string[],
): Promise<CachedNoticeFeed> {
  let parsed: unknown
  try {
    parsed = parseStoredJson(await fs.readFile(path.join(dir, NOTICE_CACHE_FILE), 'utf-8'))
  } catch {
    return EMPTY_FEED
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.items)) return EMPTY_FEED
  const items = parsed.items
    .map((item) => validateNotice(item, imageBases))
    .filter((notice): notice is Notice => notice !== null)
  const fetchedAt = typeof parsed.fetchedAt === 'string' ? parsed.fetchedAt : null
  return { fetchedAt, items }
}

export async function writeNoticeCache(dir: string, feed: CachedNoticeFeed): Promise<void> {
  await fs.mkdir(dir, { recursive: true })
  await writeFileAtomic(path.join(dir, NOTICE_CACHE_FILE), JSON.stringify(feed))
}

/** The cached file name for a notice's image, without its extension. */
function imageStem(notice: Notice): string | null {
  if (!notice.image) return null
  const digest = createHash('sha256').update(notice.image.url).digest('hex').slice(0, 16)
  return `${notice.id}-${digest}`
}

const imageDir = (dir: string): string => path.join(dir, NOTICE_IMAGE_DIR)

/** The cached image for a notice as bytes and type, or null when none is cached. */
export async function readCachedNoticeImage(
  dir: string,
  notice: Notice,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const stem = imageStem(notice)
  if (!stem) return null
  for (const [contentType, ext] of Object.entries(NOTICE_IMAGE_TYPES)) {
    try {
      const bytes = await fs.readFile(path.join(imageDir(dir), `${stem}.${ext}`))
      return { bytes, contentType }
    } catch {
      // Not cached under this type.
    }
  }
  return null
}

export async function writeCachedNoticeImage(
  dir: string,
  notice: Notice,
  bytes: Uint8Array,
  contentType: string,
): Promise<void> {
  const stem = imageStem(notice)
  const ext = NOTICE_IMAGE_TYPES[contentType]
  if (!stem || !ext) return
  await fs.mkdir(imageDir(dir), { recursive: true })
  await writeFileAtomic(path.join(imageDir(dir), `${stem}.${ext}`), bytes)
}

/** Deletes cached images that belong to no notice in `keep`. */
export async function pruneNoticeImages(dir: string, keep: readonly Notice[]): Promise<void> {
  const stems = new Set(keep.map(imageStem).filter((stem): stem is string => stem !== null))
  let names: string[]
  try {
    names = await fs.readdir(imageDir(dir))
  } catch {
    return
  }
  await Promise.all(
    names
      .filter((name) => !stems.has(path.parse(name).name))
      .map((name) => fs.rm(path.join(imageDir(dir), name), { force: true })),
  )
}
