/**
 * Keeps the notice feed: reads the cache at launch, checks the website once a few seconds after the
 * main window shows, and on demand. A check made sooner is that launch's check. A failed check
 * keeps what it had and says nothing unless the user asked for it.
 */
import type {
  Notice,
  NoticeChannel,
  NoticeCheckResult,
  NoticeView,
  NoticesSnapshot,
} from '../../shared/notices'
import type { NoticePrefs } from '../../services/configuration/configurationDefaults'
import type { ConfigWriteOptions } from '../../services/configuration/ConfigFile'
import { createLogger } from '../../shared/logger'
import { boundedFetch, type NoticeFetch } from './boundedFetch'
import {
  NOTICE_IMAGE_TYPES,
  pruneNoticeImages,
  readCachedNoticeImage,
  readNoticeCache,
  writeCachedNoticeImage,
  writeNoticeCache,
  type CachedNoticeFeed,
} from './noticeCache'
import { isAllowedNoticeLink, parseNoticeFeed } from './noticeFeed'
import { nextNoticeChange, noticeApplies, type NoticeAudience } from './noticeFilter'

const log = createLogger('notices')

export const FIRST_CHECK_DELAY_MS = 5_000
const NOTICE_FETCH_TIMEOUT_MS = 5_000
const FEED_MAX_BYTES = 256 * 1024
const IMAGE_MAX_BYTES = 2 * 1024 * 1024
export const READ_IDS_KEPT = 500
/** The longest delay `setTimeout` holds. A longer one fires at once. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1

interface NoticePrefsStore {
  get(): NoticePrefs
  set(prefs: NoticePrefs, options?: ConfigWriteOptions): Promise<void>
}

export interface NoticeServiceOptions {
  fetch: NoticeFetch
  feedUrl: string
  /** Upload folders images may load from. */
  imageBases: readonly string[]
  /** The folder the feed cache and its image folder live in. */
  cacheDir: string
  appVersion: string
  channel: Exclude<NoticeChannel, 'all'>
  prefs: NoticePrefsStore
  /** Tells every window the notices changed. */
  broadcast: (snapshot: NoticesSnapshot) => void
  /** Opens a link in the browser, false when it is refused. */
  openExternal: (url: string) => Promise<boolean>
  now?: () => number
  timeoutMs?: number
}

/** Notices are on, and the user said so when asked. */
const fetchesAllowed = (prefs: NoticePrefs): boolean => prefs.enabled && prefs.permissionAnswered

const mimeType = (contentType: string): string => contentType.split(';')[0].trim().toLowerCase()

function toView(notice: Notice, read: boolean): NoticeView {
  let linkHost: string | null = null
  if (notice.url) linkHost = new URL(notice.url).hostname
  return {
    id: notice.id,
    kind: notice.kind,
    severity: notice.severity,
    title: notice.title,
    summary: notice.summary,
    linkHost,
    image: notice.image
      ? { width: notice.image.width, height: notice.image.height, alt: notice.image.alt }
      : null,
    yargVersions: [...notice.yargVersions],
    published: notice.published,
    read,
  }
}

export class NoticeService {
  private feed: CachedNoticeFeed = { fetchedAt: null, items: [] }
  private inFlight: Promise<NoticeCheckResult> | null = null
  private readonly imageFetches = new Map<number, Promise<string | null>>()
  private prefsWrite: Promise<void> = Promise.resolve()
  private pageRequested = false
  private firstCheckTimer: ReturnType<typeof setTimeout> | null = null
  private changeTimer: ReturnType<typeof setTimeout> | null = null
  private started = false
  private checkedThisLaunch = false
  /** Aborted by `dispose`, which cancels the fetches in flight. */
  private readonly lifetime = new AbortController()
  private readonly now: () => number
  private readonly timeoutMs: number
  /** Settles once the cached feed has been read. */
  readonly loaded: Promise<void>

  constructor(private readonly options: NoticeServiceOptions) {
    this.now = options.now ?? Date.now
    this.timeoutMs = options.timeoutMs ?? NOTICE_FETCH_TIMEOUT_MS
    this.loaded = readNoticeCache(options.cacheDir, options.imageBases).then((feed) => {
      this.feed = feed
      this.publish()
    })
  }

  /** Arms the launch check unless a check has run. Called once the main window is showing. */
  start(): void {
    if (this.started) return
    this.started = true
    if (this.checkedThisLaunch) return
    this.firstCheckTimer = setTimeout(() => {
      this.firstCheckTimer = null
      void this.check()
    }, FIRST_CHECK_DELAY_MS)
    this.firstCheckTimer.unref?.()
  }

  /**
   * Stops the timers and cancels the check and image fetches in flight, settling once they have
   * stopped. The service writes no settings or cache after this.
   */
  async dispose(): Promise<void> {
    this.lifetime.abort()
    if (this.firstCheckTimer) clearTimeout(this.firstCheckTimer)
    this.firstCheckTimer = null
    if (this.changeTimer) clearTimeout(this.changeTimer)
    this.changeTimer = null
    await Promise.allSettled([this.inFlight, ...this.imageFetches.values()])
  }

  private get disposed(): boolean {
    return this.lifetime.signal.aborted
  }

  /**
   * Fetches the feed unless notices are off or the user has not answered yet, joining a check
   * already running. New means unread and applying to this build now but not before the check, so
   * a notice moved onto this build's channel or version range counts as well as one never seen.
   */
  check(): Promise<NoticeCheckResult> {
    const prefs = this.options.prefs.get()
    if (!prefs.permissionAnswered) return Promise.resolve({ outcome: 'not-asked' })
    if (!fetchesAllowed(prefs)) return Promise.resolve({ outcome: 'disabled' })
    this.checkedThisLaunch = true
    if (this.firstCheckTimer) clearTimeout(this.firstCheckTimer)
    this.firstCheckTimer = null
    this.inFlight ??= this.fetchFeed().finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  snapshot(): NoticesSnapshot {
    const prefs = this.options.prefs.get()
    const { enabled, permissionAnswered } = prefs
    if (!fetchesAllowed(prefs)) return { enabled, permissionAnswered, notices: [] }
    const read = new Set(prefs.dismissedIds)
    return {
      enabled,
      permissionAnswered,
      notices: this.applicable().map((notice) => toView(notice, read.has(notice.id))),
    }
  }

  /** Marks a shown notice read. It stays read across launches. */
  async markRead(id: number): Promise<void> {
    if (!this.applicable().some((item) => item.id === id)) return
    if (this.options.prefs.get().dismissedIds.includes(id)) return
    await this.updatePrefs((prefs) => ({
      ...prefs,
      dismissedIds: [...prefs.dismissedIds.filter((stored) => stored !== id), id].slice(
        -READ_IDS_KEPT,
      ),
    }))
    this.publish()
  }

  /** Holds a request to show the Notifications page in the next main window page that loads. */
  requestPage(): void {
    this.pageRequested = true
  }

  /** Whether a page request is waiting, clearing it. */
  takePageRequest(): boolean {
    const requested = this.pageRequested
    this.pageRequested = false
    return requested
  }

  /** Turns notices on or off, which answers the permission question. Turning them on checks now. */
  async setEnabled(enabled: boolean): Promise<void> {
    await this.updatePrefs((prefs) => ({ ...prefs, enabled, permissionAnswered: true }))
    this.publish()
    if (enabled) void this.check()
  }

  /** Opens a shown notice's link in the browser. False when it has none or the link is refused. */
  async openLink(id: number): Promise<boolean> {
    const notice = this.shownNotice(id)
    if (!notice?.url || !isAllowedNoticeLink(notice.url)) return false
    return this.options.openExternal(notice.url)
  }

  /** A shown notice's image as a data URL, from the cache or fetched now, or null without one. */
  imageDataUrl(id: number): Promise<string | null> {
    const notice = this.shownNotice(id)
    if (!notice?.image) return Promise.resolve(null)
    let pending = this.imageFetches.get(id)
    if (!pending) {
      pending = this.loadImage(notice).finally(() => this.imageFetches.delete(id))
      this.imageFetches.set(id, pending)
    }
    return pending
  }

  /** Writes the notice settings one change at a time, each from the result of the last. */
  private updatePrefs(
    change: (prefs: NoticePrefs) => NoticePrefs,
    options?: ConfigWriteOptions,
  ): Promise<void> {
    const write = this.prefsWrite.then(() => {
      if (this.disposed) throw new Error('The notice service has stopped')
      return this.options.prefs.set(change(this.options.prefs.get()), options)
    })
    this.prefsWrite = write.catch(() => undefined)
    return write
  }

  private shownNotice(id: number): Notice | undefined {
    if (!fetchesAllowed(this.options.prefs.get())) return undefined
    return this.applicable().find((notice) => notice.id === id)
  }

  private audience(): NoticeAudience {
    return { appVersion: this.options.appVersion, channel: this.options.channel }
  }

  private applicable(): Notice[] {
    const audience = this.audience()
    const nowMs = this.now()
    return this.feed.items.filter((notice) => noticeApplies(notice, audience, nowMs))
  }

  private publish(): void {
    this.options.broadcast(this.snapshot())
    this.scheduleNextChange()
  }

  /** Publishes again when a notice for this build is next published or expires. */
  private scheduleNextChange(): void {
    if (this.changeTimer) clearTimeout(this.changeTimer)
    this.changeTimer = null
    if (this.disposed || !fetchesAllowed(this.options.prefs.get())) return
    const nowMs = this.now()
    const next = nextNoticeChange(this.feed.items, this.audience(), nowMs)
    if (next === null) return
    this.changeTimer = setTimeout(
      () => {
        this.changeTimer = null
        if (this.now() >= next) this.publish()
        else this.scheduleNextChange()
      },
      Math.min(next - nowMs, MAX_TIMER_DELAY_MS),
    )
    this.changeTimer.unref?.()
  }

  private async fetchFeed(): Promise<NoticeCheckResult> {
    const { feedUrl, cacheDir } = this.options
    const result = await boundedFetch(
      this.options.fetch,
      feedUrl,
      {
        timeoutMs: this.timeoutMs,
        maxBytes: FEED_MAX_BYTES,
        acceptsContentType: (type) => mimeType(type) === 'application/json',
      },
      this.lifetime.signal,
    )
    if (!result.ok) {
      log.debug(`Notice check failed: ${result.reason}`)
      return { outcome: 'failed' }
    }
    let body: unknown
    try {
      body = JSON.parse(new TextDecoder().decode(result.bytes))
    } catch (error) {
      log.debug('Notice feed is not JSON:', error)
      return { outcome: 'failed' }
    }
    const items = parseNoticeFeed(body, this.options.imageBases)
    if (!items) {
      log.debug('Notice feed is not an array')
      return { outcome: 'failed' }
    }
    if (this.disposed) return { outcome: 'failed' }

    const before = new Set(this.applicable().map((notice) => notice.id))
    const fetchedAt = new Date(this.now()).toISOString()
    this.feed = { fetchedAt, items }
    try {
      await writeNoticeCache(cacheDir, this.feed)
    } catch (error) {
      log.warn('Failed to write the notice cache:', error)
    }
    try {
      await this.updatePrefs((prefs) => ({ ...prefs, lastCheckedAt: fetchedAt }), {
        automatic: true,
      })
    } catch (error) {
      log.warn('Failed to record the notice check time:', error)
    }
    if (this.disposed) return { outcome: 'failed' }
    try {
      await pruneNoticeImages(cacheDir, items)
    } catch (error) {
      log.debug('Failed to prune notice images:', error)
    }
    this.publish()
    void this.prefetchImages()

    const read = new Set(this.options.prefs.get().dismissedIds)
    const count = this.applicable().filter(
      (notice) => !before.has(notice.id) && !read.has(notice.id),
    ).length
    return count > 0 ? { outcome: 'new', count } : { outcome: 'up-to-date' }
  }

  /** Caches the images of the notices that apply, so they show offline. */
  private async prefetchImages(): Promise<void> {
    for (const notice of this.applicable()) {
      if (this.disposed) return
      if (notice.image) await this.imageDataUrl(notice.id)
    }
  }

  private async loadImage(notice: Notice): Promise<string | null> {
    const { cacheDir } = this.options
    const cached = await readCachedNoticeImage(cacheDir, notice)
    if (cached) return toDataUrl(cached.bytes, cached.contentType)
    if (!notice.image) return null
    const result = await boundedFetch(
      this.options.fetch,
      notice.image.url,
      {
        timeoutMs: this.timeoutMs,
        maxBytes: IMAGE_MAX_BYTES,
        acceptsContentType: (type) => Object.hasOwn(NOTICE_IMAGE_TYPES, mimeType(type)),
      },
      this.lifetime.signal,
    )
    if (this.disposed) return null
    if (!result.ok) {
      log.debug(`Notice ${notice.id} image failed: ${result.reason}`)
      return null
    }
    const contentType = mimeType(result.contentType)
    try {
      await writeCachedNoticeImage(cacheDir, notice, result.bytes, contentType)
    } catch (error) {
      log.debug(`Failed to cache the notice ${notice.id} image:`, error)
    }
    return toDataUrl(result.bytes, contentType)
  }
}

function toDataUrl(bytes: Uint8Array, contentType: string): string {
  return `data:${contentType};base64,${Buffer.from(bytes).toString('base64')}`
}
