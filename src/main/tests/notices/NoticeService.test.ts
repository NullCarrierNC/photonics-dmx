import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FIRST_CHECK_DELAY_MS, NoticeService, READ_IDS_KEPT } from '../../notices/NoticeService'
import type { NoticeFetch } from '../../notices/boundedFetch'
import { NOTICE_CACHE_FILE, NOTICE_IMAGE_DIR } from '../../notices/noticeCache'
import {
  DEFAULT_NOTICE_PREFS,
  type NoticePrefs,
} from '../../../services/configuration/configurationDefaults'
import type { ConfigWriteOptions } from '../../../services/configuration/ConfigFile'
import type { NoticesSnapshot } from '../../../shared/notices'
import {
  fakeFetch,
  feedItem,
  hangingFetch,
  heldFetch,
  IMAGE_BASES,
  jsonResponse,
  redirectingFetch,
  releaseItem,
} from '../helpers/noticeFeed'

const FEED_URL = 'https://photonics.rocks/wp-json/wp/v2/photonics_notice'
const NOW = Date.parse('2026-10-10T00:00:00Z')
const IMAGE_URL = 'https://photonics.rocks/wp-content/uploads/2026/09/dmx-loop.png'
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])

const critical = feedItem({
  id: 710,
  kind: 'advisory',
  severity: 'critical',
  title: 'YARG v6 changed the packet format',
  appliesTo: '<0.8.1',
})
const warning = feedItem({ id: 720, severity: 'warning', title: 'Check your sACN universe' })
const news = feedItem({ id: 716, title: 'Defaults only', url: null })

/** An install whose user said yes to the checks. */
const ANSWERED: NoticePrefs = { ...DEFAULT_NOTICE_PREFS, permissionAnswered: true }

let cacheDir: string
let storedPrefs: NoticePrefs
let writeOptions: (ConfigWriteOptions | undefined)[]
let launched: NoticeService[] = []

beforeEach(() => {
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-notices-'))
  storedPrefs = { ...ANSWERED }
  writeOptions = []
})

afterEach(async () => {
  await Promise.all(launched.map((service) => service.dispose()))
  launched = []
  fs.rmSync(cacheDir, { recursive: true, force: true })
})

/** A service over the shared cache folder and prefs, as one launch of the app would make. */
function launch(fetch: NoticeFetch, appVersion = '0.8.0', now = () => NOW) {
  const broadcasts: NoticesSnapshot[] = []
  const opened: string[] = []
  const service = new NoticeService({
    fetch,
    feedUrl: FEED_URL,
    imageBases: IMAGE_BASES,
    cacheDir,
    appVersion,
    channel: 'public',
    prefs: {
      get: () => storedPrefs,
      set: async (prefs, options) => {
        storedPrefs = prefs
        writeOptions.push(options)
      },
    },
    broadcast: (snapshot) => broadcasts.push(snapshot),
    openExternal: async (url) => {
      opened.push(url)
      return true
    },
    now,
    timeoutMs: 50,
  })
  launched.push(service)
  return { service, broadcasts, opened }
}

const serving = (body: unknown) => fakeFetch(async () => jsonResponse(body))

const ids = (snapshot: NoticesSnapshot): number[] => snapshot.notices.map((notice) => notice.id)

const readCacheFile = (): unknown =>
  JSON.parse(fs.readFileSync(path.join(cacheDir, NOTICE_CACHE_FILE), 'utf-8'))

describe('NoticeService checks', () => {
  it('reports new notices, counting only ids the cache did not hold', async () => {
    const { service } = launch(serving([news]).fetch)
    await service.loaded
    await service.check()

    const next = launch(serving([news, warning, critical]).fetch)
    await next.service.loaded

    expect(await next.service.check()).toEqual({ outcome: 'new', count: 2 })
  })

  it('reports up to date when nothing new arrived', async () => {
    const { service } = launch(serving([news]).fetch)
    await service.loaded

    expect(await service.check()).toEqual({ outcome: 'new', count: 1 })
    expect(await service.check()).toEqual({ outcome: 'up-to-date' })
  })

  it('leaves notices that do not apply to this build out of the count', async () => {
    const laser = feedItem({ id: 730, channel: 'laser' })
    const { service } = launch(serving([laser]).fetch)
    await service.loaded

    expect(await service.check()).toEqual({ outcome: 'up-to-date' })
  })

  it('counts a notice that starts applying to this build as new', async () => {
    const { service } = launch(serving([feedItem({ id: 730, channel: 'laser' })]).fetch)
    await service.loaded
    await service.check()

    const moved = launch(serving([feedItem({ id: 730, channel: 'public' })]).fetch)
    await moved.service.loaded

    expect(await moved.service.check()).toEqual({ outcome: 'new', count: 1 })
  })

  it('leaves a read notice out of the count when it applies again', async () => {
    storedPrefs = { ...storedPrefs, dismissedIds: [730] }
    const { service } = launch(serving([feedItem({ id: 730, channel: 'laser' })]).fetch)
    await service.loaded
    await service.check()

    const moved = launch(serving([feedItem({ id: 730, channel: 'public' })]).fetch)
    await moved.service.loaded

    expect(await moved.service.check()).toEqual({ outcome: 'up-to-date' })
  })

  it('reports a failure when the feed cannot be read', async () => {
    const { service } = launch(fakeFetch(async () => jsonResponse([], { status: 503 })).fetch)
    await service.loaded

    expect(await service.check()).toEqual({ outcome: 'failed' })
  })

  it('makes no request while notices are off', async () => {
    storedPrefs = { ...storedPrefs, enabled: false }
    const { fetch, calls } = serving([news])
    const { service } = launch(fetch)
    await service.loaded

    expect(await service.check()).toEqual({ outcome: 'disabled' })
    expect(calls).toHaveLength(0)
    expect(service.snapshot()).toEqual({ enabled: false, permissionAnswered: true, notices: [] })
  })

  it('joins a check already running', async () => {
    const { fetch, calls } = serving([news])
    const { service } = launch(fetch)
    await service.loaded

    const [first, second] = await Promise.all([service.check(), service.check()])

    expect(calls).toHaveLength(1)
    expect(second).toEqual(first)
  })

  it('records when the feed was last fetched', async () => {
    const { service } = launch(serving([news]).fetch)
    await service.loaded
    await service.check()

    expect(storedPrefs.lastCheckedAt).toBe('2026-10-10T00:00:00.000Z')
  })

  it('records the fetch time as an automatic write', async () => {
    const { service } = launch(serving([news]).fetch)
    await service.loaded
    await service.check()

    expect(writeOptions).toEqual([{ automatic: true }])
  })

  it('checks once, a few seconds after start', async () => {
    jest.useFakeTimers()
    try {
      const { fetch, calls } = fakeFetch(async () => jsonResponse([], { status: 503 }))
      const { service } = launch(fetch)
      service.start()
      service.start()

      await jest.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS - 1)
      expect(calls).toHaveLength(0)
      await jest.advanceTimersByTimeAsync(1)
      expect(calls).toHaveLength(1)
      await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      expect(calls).toHaveLength(1)
    } finally {
      jest.useRealTimers()
    }
  })

  it('takes a check on demand before the launch check as the launch check', async () => {
    jest.useFakeTimers()
    try {
      const { fetch, calls } = fakeFetch(async () => jsonResponse([], { status: 503 }))
      const { service } = launch(fetch)
      service.start()
      await jest.advanceTimersByTimeAsync(1000)

      await service.check()
      await jest.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS)

      expect(calls).toHaveLength(1)
    } finally {
      jest.useRealTimers()
    }
  })

  it('makes no check when disposed before the launch check', async () => {
    jest.useFakeTimers()
    try {
      const { fetch, calls } = fakeFetch(async () => jsonResponse([], { status: 503 }))
      const { service } = launch(fetch)
      service.start()

      await service.dispose()
      await jest.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS)

      expect(calls).toHaveLength(0)
    } finally {
      jest.useRealTimers()
    }
  })

  it('writes nothing once disposed during a check', async () => {
    const { fetch, release } = heldFetch(() => jsonResponse([news]))
    const { service } = launch(fetch)
    await service.loaded
    const checking = service.check()

    await service.dispose()
    release()

    expect(await checking).toEqual({ outcome: 'failed' })
    expect(storedPrefs).toEqual(ANSWERED)
    expect(fs.existsSync(path.join(cacheDir, NOTICE_CACHE_FILE))).toBe(false)
  })

  it('refuses a settings change once disposed', async () => {
    const { service } = launch(serving([news]).fetch)
    await service.loaded
    await service.check()
    const before = storedPrefs

    await service.dispose()

    await expect(service.markRead(716)).rejects.toThrow()
    expect(storedPrefs).toBe(before)
  })

  it('checks straight away when notices are turned on', async () => {
    storedPrefs = { ...storedPrefs, enabled: false }
    const { fetch, calls } = serving([news])
    const { service } = launch(fetch)
    await service.loaded

    await service.setEnabled(true)

    expect(storedPrefs.enabled).toBe(true)
    expect(calls).toHaveLength(1)
  })
})

describe('NoticeService permission', () => {
  beforeEach(() => {
    storedPrefs = { ...DEFAULT_NOTICE_PREFS }
  })

  it('makes no request before the user answers, launch check included', async () => {
    jest.useFakeTimers()
    try {
      const { fetch, calls } = serving([news])
      const { service } = launch(fetch)
      service.start()
      await jest.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS)

      expect(await service.check()).toEqual({ outcome: 'not-asked' })
      expect(calls).toHaveLength(0)
      expect(service.snapshot()).toEqual({ enabled: true, permissionAnswered: false, notices: [] })
    } finally {
      jest.useRealTimers()
    }
  })

  it('stores a yes and checks straight away', async () => {
    const { fetch, calls } = serving([news])
    const { service, broadcasts } = launch(fetch)
    await service.loaded

    await service.setEnabled(true)

    expect(storedPrefs).toMatchObject({ enabled: true, permissionAnswered: true })
    expect(calls).toHaveLength(1)
    expect(broadcasts.at(-1)).toMatchObject({ enabled: true, permissionAnswered: true })
  })

  it('checks once in a launch whose question is answered yes before the launch check', async () => {
    jest.useFakeTimers()
    try {
      const { fetch, calls } = fakeFetch(async () => jsonResponse([], { status: 503 }))
      const { service } = launch(fetch)
      service.start()
      await jest.advanceTimersByTimeAsync(1000)

      await service.setEnabled(true)
      await jest.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS)

      expect(calls).toHaveLength(1)
    } finally {
      jest.useRealTimers()
    }
  })

  it('stores a no and makes no request', async () => {
    const { fetch, calls } = serving([news])
    const { service } = launch(fetch)
    await service.loaded

    await service.setEnabled(false)
    await service.check()

    expect(storedPrefs).toMatchObject({ enabled: false, permissionAnswered: true })
    expect(calls).toHaveLength(0)
  })

  it("stores the user's answer as a user write", async () => {
    const { service } = launch(serving([news]).fetch)
    await service.loaded

    await service.setEnabled(false)

    expect(writeOptions).toEqual([undefined])
  })
})

describe('NoticeService schedule', () => {
  const HOUR_MS = 60 * 60 * 1000
  const DAY_MS = 24 * HOUR_MS

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  async function launchChecked(items: Record<string, unknown>[]) {
    const launched = launch(serving(items).fetch, '0.8.0', () => Date.now())
    await launched.service.loaded
    await launched.service.check()
    return launched
  }

  it('tells every window when a notice expires', async () => {
    const expiring = feedItem({ id: 750, expires: '2026-10-10T01:00:00Z' })
    const { broadcasts } = await launchChecked([news, expiring])
    expect(ids(broadcasts.at(-1)!)).toEqual([716, 750])

    await jest.advanceTimersByTimeAsync(HOUR_MS - 1)
    expect(ids(broadcasts.at(-1)!)).toEqual([716, 750])
    await jest.advanceTimersByTimeAsync(1)
    expect(ids(broadcasts.at(-1)!)).toEqual([716])
  })

  it('tells every window when a scheduled notice is published', async () => {
    const scheduled = feedItem({ id: 751, published: '2026-10-10T00:30:00Z' })
    const { broadcasts } = await launchChecked([news, scheduled])
    expect(ids(broadcasts.at(-1)!)).toEqual([716])

    await jest.advanceTimersByTimeAsync(HOUR_MS / 2)
    expect(ids(broadcasts.at(-1)!)).toEqual([751, 716])
  })

  it('waits past the timer range for a notice published weeks ahead', async () => {
    const later = feedItem({ id: 752, published: '2026-11-19T00:00:00Z' })
    const { broadcasts } = await launchChecked([news, later])
    const published = broadcasts.length

    await jest.advanceTimersByTimeAsync(39 * DAY_MS)
    expect(broadcasts).toHaveLength(published)
    await jest.advanceTimersByTimeAsync(DAY_MS)
    expect(ids(broadcasts.at(-1)!)).toEqual([752, 716])
  })

  it('republishes nothing for a notice on another channel', async () => {
    const laser = feedItem({ id: 753, channel: 'laser', expires: '2026-10-10T01:00:00Z' })
    const { broadcasts } = await launchChecked([news, laser])
    const published = broadcasts.length

    await jest.advanceTimersByTimeAsync(DAY_MS)
    expect(broadcasts).toHaveLength(published)
  })

  it('republishes nothing once disposed', async () => {
    const expiring = feedItem({ id: 750, expires: '2026-10-10T01:00:00Z' })
    const { service, broadcasts } = await launchChecked([news, expiring])
    const published = broadcasts.length

    await service.dispose()
    await jest.advanceTimersByTimeAsync(DAY_MS)
    expect(broadcasts).toHaveLength(published)
  })
})

describe('NoticeService failures', () => {
  const failures: [string, NoticeFetch][] = [
    ['a timeout', hangingFetch],
    [
      'a network error',
      fakeFetch(async () => {
        throw new TypeError('net::ERR_NAME_NOT_RESOLVED')
      }).fetch,
    ],
    ['a 500', fakeFetch(async () => jsonResponse([], { status: 500 })).fetch],
    [
      'the wrong content type',
      fakeFetch(async () => new Response('[]', { headers: { 'content-type': 'text/html' } })).fetch,
    ],
    [
      'an oversize content length',
      fakeFetch(
        async () =>
          new Response('[]', {
            headers: { 'content-type': 'application/json', 'content-length': '300000' },
          }),
      ).fetch,
    ],
    [
      'an oversize streamed body',
      fakeFetch(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                const chunk = new TextEncoder().encode(' '.repeat(64 * 1024))
                for (let i = 0; i < 5; i += 1) controller.enqueue(chunk)
                controller.close()
              },
            }),
            { headers: { 'content-type': 'application/json' } },
          ),
      ).fetch,
    ],
    [
      'bad JSON',
      fakeFetch(async () => new Response('[{', { headers: { 'content-type': 'application/json' } }))
        .fetch,
    ],
    ['a top-level object', serving({ notices: [news] }).fetch],
    ['a redirect', redirectingFetch([critical])],
  ]

  it.each(failures)('keeps the cached feed and raises nothing on %s', async (_label, fetch) => {
    const first = launch(serving([news, warning]).fetch)
    await first.service.loaded
    await first.service.check()
    const cached = readCacheFile()

    const { service, broadcasts } = launch(fetch)
    await service.loaded
    const shownBefore = service.snapshot()
    const published = broadcasts.length

    expect(await service.check()).toEqual({ outcome: 'failed' })
    expect(service.snapshot()).toEqual(shownBefore)
    expect(broadcasts).toHaveLength(published)
    expect(readCacheFile()).toEqual(cached)
  })
})

describe('NoticeService cache', () => {
  it('shows notices from the cache when the network is down', async () => {
    const online = launch(serving([news, warning]).fetch)
    await online.service.loaded
    await online.service.check()

    const offline = launch(hangingFetch)
    await offline.service.loaded

    expect(ids(offline.service.snapshot())).toEqual([716, 720])
    expect(offline.broadcasts.at(-1)).toEqual(offline.service.snapshot())
  })

  it('clears the cache when the feed comes back empty', async () => {
    const { service } = launch(serving([news]).fetch)
    await service.loaded
    await service.check()

    const emptied = launch(serving([]).fetch)
    await emptied.service.loaded
    await emptied.service.check()

    expect(emptied.service.snapshot().notices).toEqual([])
    expect(readCacheFile()).toMatchObject({ items: [] })
  })

  it('treats a corrupt cache file as empty and recovers on the next good fetch', async () => {
    fs.writeFileSync(path.join(cacheDir, NOTICE_CACHE_FILE), '{"items": [')
    const { service } = launch(serving([news]).fetch)
    await service.loaded

    expect(service.snapshot().notices).toEqual([])
    await service.check()
    expect(ids(service.snapshot())).toEqual([716])
  })

  it('validates cached items again on load', async () => {
    fs.writeFileSync(
      path.join(cacheDir, NOTICE_CACHE_FILE),
      JSON.stringify({
        fetchedAt: null,
        items: [news, { ...warning, url: 'https://photonics.rocks.evil.example/' }],
      }),
    )
    const { service } = launch(hangingFetch)
    await service.loaded

    expect(ids(service.snapshot())).toEqual([716])
  })
})

describe('NoticeService read state', () => {
  async function launchWithFeed(appVersion = '0.8.0') {
    const launched = launch(serving([critical, warning, news]).fetch, appVersion)
    await launched.service.loaded
    await launched.service.check()
    return launched
  }

  const read = (snapshot: NoticesSnapshot, id: number): boolean | undefined =>
    snapshot.notices.find((notice) => notice.id === id)?.read

  it('shows every notice unread until it is marked read', async () => {
    const { service } = await launchWithFeed()

    expect(service.snapshot().notices.map((notice) => notice.read)).toEqual([false, false, false])
  })

  it('keeps a read notice read across a restart', async () => {
    const { service } = await launchWithFeed()
    await service.markRead(720)

    expect(storedPrefs.dismissedIds).toEqual([720])
    const restarted = launch(hangingFetch)
    await restarted.service.loaded
    expect(read(restarted.service.snapshot(), 720)).toBe(true)
  })

  it('keeps a read critical notice read across a restart', async () => {
    const { service } = await launchWithFeed()
    await service.markRead(710)

    const restarted = launch(hangingFetch)
    await restarted.service.loaded
    expect(read(restarted.service.snapshot(), 710)).toBe(true)
  })

  it('drops a critical notice once the installed version leaves its range', async () => {
    await launchWithFeed()

    const upgraded = launch(hangingFetch, '0.8.1')
    await upgraded.service.loaded

    expect(ids(upgraded.service.snapshot())).not.toContain(710)
  })

  it('records nothing for a notice that is not shown, or already read', async () => {
    const { service, broadcasts } = await launchWithFeed()
    await service.markRead(720)
    const published = broadcasts.length

    await service.markRead(720)
    await service.markRead(999)

    expect(storedPrefs.dismissedIds).toEqual([720])
    expect(broadcasts).toHaveLength(published)
  })

  it('keeps the most recent read ids', async () => {
    storedPrefs = {
      ...storedPrefs,
      dismissedIds: Array.from({ length: READ_IDS_KEPT }, (_, i) => 1000 + i),
    }
    const { service } = await launchWithFeed()
    await service.markRead(720)

    expect(storedPrefs.dismissedIds).toHaveLength(READ_IDS_KEPT)
    expect(storedPrefs.dismissedIds[0]).toBe(1001)
    expect(storedPrefs.dismissedIds.at(-1)).toBe(720)
  })

  it('records notices read at the same time without losing one', async () => {
    const { service } = await launchWithFeed()

    await Promise.all([service.markRead(720), service.markRead(716)])

    expect([...storedPrefs.dismissedIds].sort()).toEqual([716, 720])
  })

  it('tells every window when a notice is read', async () => {
    const { service, broadcasts } = await launchWithFeed()
    await service.markRead(720)

    expect(read(broadcasts.at(-1)!, 720)).toBe(true)
  })
})

describe('NoticeService links and images', () => {
  it('opens the link of a shown notice', async () => {
    const release = releaseItem({ id: 709 })
    const { service, opened } = launch(serving([release]).fetch)
    await service.loaded
    await service.check()

    expect(await service.openLink(709)).toBe(true)
    expect(opened).toEqual(['https://github.com/NullCarrierNC/photonics-dmx/releases/tag/v0.8.1'])
  })

  it('opens nothing for a notice without a link or one not shown', async () => {
    const { service, opened } = launch(serving([news]).fetch)
    await service.loaded
    await service.check()

    expect(await service.openLink(716)).toBe(false)
    expect(await service.openLink(999)).toBe(false)
    expect(opened).toEqual([])
  })

  it('names only the link host in the snapshot', async () => {
    const { service } = launch(serving([warning]).fetch)
    await service.loaded
    await service.check()

    expect(service.snapshot().notices[0]).toMatchObject({ linkHost: 'photonics.rocks' })
    expect(JSON.stringify(service.snapshot())).not.toContain('https://')
  })

  const withImage = feedItem({
    id: 740,
    image: { url: IMAGE_URL, width: 1024, height: 576, alt: 'A DMX loop' },
  })

  function imageServer(imageResponse: () => Response) {
    return fakeFetch(async (url) =>
      url === IMAGE_URL ? imageResponse() : jsonResponse([withImage]),
    )
  }

  it('serves an image as a data URL and caches it for offline use', async () => {
    const { fetch } = imageServer(
      () => new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } }),
    )
    const { service } = launch(fetch)
    await service.loaded
    await service.check()

    const expected = `data:image/png;base64,${Buffer.from(PNG_BYTES).toString('base64')}`
    expect(await service.imageDataUrl(740)).toBe(expected)
    expect(fs.readdirSync(path.join(cacheDir, NOTICE_IMAGE_DIR))).toHaveLength(1)

    const offline = launch(hangingFetch)
    await offline.service.loaded
    expect(await offline.service.imageDataUrl(740)).toBe(expected)
  })

  it('refuses an SVG image', async () => {
    const { fetch } = imageServer(
      () => new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }),
    )
    const { service } = launch(fetch)
    await service.loaded
    await service.check()

    expect(await service.imageDataUrl(740)).toBeNull()
  })

  it('caches no image once disposed during the prefetch', async () => {
    const held = heldFetch(
      () => new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } }),
    )
    const { service } = launch((url, init) =>
      url === IMAGE_URL ? held.fetch(url, init) : Promise.resolve(jsonResponse([withImage])),
    )
    await service.loaded
    await service.check()
    const image = service.imageDataUrl(740)

    await service.dispose()
    held.release()

    expect(await image).toBeNull()
    const imageDir = path.join(cacheDir, NOTICE_IMAGE_DIR)
    expect(fs.existsSync(imageDir) ? fs.readdirSync(imageDir) : []).toEqual([])
  })

  it('drops cached images no notice holds after a fetch', async () => {
    const { fetch } = imageServer(
      () => new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } }),
    )
    const { service } = launch(fetch)
    await service.loaded
    await service.check()
    await service.imageDataUrl(740)

    const emptied = launch(serving([]).fetch)
    await emptied.service.loaded
    await emptied.service.check()

    expect(fs.readdirSync(path.join(cacheDir, NOTICE_IMAGE_DIR))).toEqual([])
  })
})
