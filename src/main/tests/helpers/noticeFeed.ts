import { jest } from '@jest/globals'
import type { NoticeFetch } from '../../notices/boundedFetch'
import type { NoticeChannelTarget } from '../../ipc/notice-handlers'
import type { NoticeCheckResult, NoticesSnapshot } from '../../../shared/notices'

export const IMAGE_BASES = ['https://photonics.rocks/wp-content/uploads/']

/** A schema 1 feed item that passes validation, with any field replaced. */
export function feedItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    id: 709,
    kind: 'news',
    channel: 'all',
    severity: 'info',
    title: 'Photonics news',
    summary: 'Line one\nLine two',
    url: 'https://photonics.rocks/news/item/',
    version: null,
    appliesTo: '*',
    yargVersions: [],
    published: '2026-10-08T15:58:29Z',
    expires: null,
    image: null,
    ...overrides,
  }
}

export function releaseItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return feedItem({
    kind: 'release',
    title: 'Photonics 0.8.1 is out',
    url: 'https://github.com/NullCarrierNC/photonics-dmx/releases/tag/v0.8.1',
    version: '0.8.1',
    appliesTo: '<0.8.1',
    ...overrides,
  })
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=UTF-8' },
    ...init,
  })
}

/** A fetch that answers each call from `respond`, recording the URLs and options it was given. */
export function fakeFetch(respond: (url: string, init: RequestInit) => Promise<Response>): {
  fetch: NoticeFetch
  calls: { url: string; init: RequestInit }[]
} {
  const calls: { url: string; init: RequestInit }[] = []
  return {
    calls,
    fetch: (url, init) => {
      calls.push({ url, init })
      return respond(url, init)
    },
  }
}

/**
 * A fetch shaped like Electron's `net.fetch` for a URL that redirects: it follows to `body` unless
 * the request sets `redirect: 'error'`, and its Response carries no `url`.
 */
export function redirectingFetch(body: unknown): NoticeFetch {
  return async (_url, init) => {
    if (init.redirect === 'error') {
      throw new Error("Attempted to redirect, but redirect policy was 'error'")
    }
    return jsonResponse(body)
  }
}

/**
 * A fetch whose calls wait for `release`, then answer from `respond`, as do any calls made after
 * it. A call rejects once its signal aborts.
 */
export function heldFetch(respond: (url: string) => Response): {
  fetch: NoticeFetch
  release: () => void
} {
  let released = false
  const waiting: (() => void)[] = []
  return {
    fetch: (url, init) =>
      new Promise((resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        if (released) resolve(respond(url))
        else waiting.push(() => resolve(respond(url)))
      }),
    release: () => {
      released = true
      for (const answer of waiting.splice(0)) answer()
    },
  }
}

/** A fetch that never answers until its signal aborts. */
export const hangingFetch: NoticeFetch = (_url, init) =>
  new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
  })

/** A notice service for the IPC channels, answering an empty snapshot and an up-to-date check. */
export function fakeNoticeService() {
  return {
    loaded: Promise.resolve(),
    snapshot: jest.fn(
      (): NoticesSnapshot => ({ enabled: true, permissionAnswered: true, notices: [] }),
    ),
    check: jest.fn(async (): Promise<NoticeCheckResult> => ({ outcome: 'up-to-date' })),
    markRead: jest.fn(async (_id: number) => undefined),
    openLink: jest.fn(async (_id: number) => true),
    imageDataUrl: jest.fn(
      async (_id: number): Promise<string | null> => 'data:image/png;base64,AA==',
    ),
    setEnabled: jest.fn(async (_enabled: boolean) => undefined),
    takePageRequest: jest.fn(() => false),
  } satisfies NoticeChannelTarget
}
