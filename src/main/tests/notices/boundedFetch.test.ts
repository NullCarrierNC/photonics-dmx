import { describe, expect, it } from '@jest/globals'
import { boundedFetch, type BoundedFetchLimits } from '../../notices/boundedFetch'
import { fakeFetch, hangingFetch, jsonResponse, redirectingFetch } from '../helpers/noticeFeed'

const URL_ = 'https://photonics.rocks/wp-json/wp/v2/photonics_notice'

const limits: BoundedFetchLimits = {
  timeoutMs: 50,
  maxBytes: 64,
  acceptsContentType: (type) => type.startsWith('application/json'),
}

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
      controller.close()
    },
  })
}

describe('boundedFetch', () => {
  it('returns the body of a 200 response', async () => {
    const { fetch } = fakeFetch(async () => jsonResponse([]))

    const result = await boundedFetch(fetch, URL_, limits)

    expect(result).toEqual({
      ok: true,
      bytes: new TextEncoder().encode('[]'),
      contentType: 'application/json; charset=UTF-8',
    })
  })

  it('sends a plain GET with no credentials and no query string', async () => {
    const { fetch, calls } = fakeFetch(async () => jsonResponse([]))

    await boundedFetch(fetch, URL_, limits)

    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe(URL_)
    expect(calls[0].init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error' })
    expect(calls[0].init.headers).toBeUndefined()
  })

  it('times out a request that never answers', async () => {
    const result = await boundedFetch(hangingFetch, URL_, limits)

    expect(result).toEqual({ ok: false, reason: 'timed out after 50 ms' })
  })

  it('stops a request when it is cancelled', async () => {
    const cancel = new AbortController()
    const pending = boundedFetch(hangingFetch, URL_, limits, cancel.signal)

    cancel.abort()

    expect(await pending).toEqual({ ok: false, reason: 'cancelled' })
  })

  it('makes no request once cancelled', async () => {
    const { fetch, calls } = fakeFetch(async () => jsonResponse([]))
    const cancel = new AbortController()
    cancel.abort()

    expect(await boundedFetch(fetch, URL_, limits, cancel.signal)).toEqual({
      ok: false,
      reason: 'cancelled',
    })
    expect(calls).toHaveLength(0)
  })

  it('fails on a network error', async () => {
    const { fetch } = fakeFetch(async () => {
      throw new TypeError('net::ERR_INTERNET_DISCONNECTED')
    })

    expect(await boundedFetch(fetch, URL_, limits)).toEqual({
      ok: false,
      reason: 'net::ERR_INTERNET_DISCONNECTED',
    })
  })

  it('fails on a status other than 200', async () => {
    const { fetch } = fakeFetch(async () => jsonResponse({ code: 'error' }, { status: 500 }))

    expect(await boundedFetch(fetch, URL_, limits)).toEqual({ ok: false, reason: 'status 500' })
  })

  it('fails on the wrong content type', async () => {
    const { fetch } = fakeFetch(
      async () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }),
    )

    expect(await boundedFetch(fetch, URL_, limits)).toEqual({
      ok: false,
      reason: 'content type text/html',
    })
  })

  it('fails up front on a declared length over the cap', async () => {
    const { fetch } = fakeFetch(
      async () =>
        new Response('[]', {
          headers: { 'content-type': 'application/json', 'content-length': '100000' },
        }),
    )

    expect(await boundedFetch(fetch, URL_, limits)).toEqual({
      ok: false,
      reason: 'content length 100000 over 64',
    })
  })

  it('aborts a streamed body once it passes the cap', async () => {
    const { fetch } = fakeFetch(
      async () =>
        new Response(streamOf(['['.padEnd(40, ' '), ' '.repeat(40), ']']), {
          headers: { 'content-type': 'application/json' },
        }),
    )

    expect(await boundedFetch(fetch, URL_, limits)).toEqual({
      ok: false,
      reason: 'body over 64 bytes',
    })
  })

  it('fails on a redirect', async () => {
    expect(await boundedFetch(redirectingFetch([]), URL_, limits)).toEqual({
      ok: false,
      reason: "Attempted to redirect, but redirect policy was 'error'",
    })
  })
})
