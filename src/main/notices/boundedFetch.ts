/**
 * A GET with a deadline over the whole request and a cap on the body, for responses from a server
 * the app does not trust. Sends no cookies or credentials.
 */

/** The slice of `fetch` the notice client calls, so tests can hand in a fake. */
export type NoticeFetch = (url: string, init: RequestInit) => Promise<Response>

export interface BoundedFetchLimits {
  timeoutMs: number
  maxBytes: number
  /** Whether a Content-Type header is acceptable. */
  acceptsContentType: (contentType: string) => boolean
  /** Whether the URL the response came from, after any redirect, is acceptable. */
  acceptsFinalUrl: (url: string) => boolean
}

export type BoundedFetchResult =
  | { ok: true; bytes: Uint8Array; contentType: string }
  | { ok: false; reason: string }

async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer())
    return bytes.byteLength > maxBytes ? null : bytes
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export async function boundedFetch(
  fetchFn: NoticeFetch,
  url: string,
  limits: BoundedFetchLimits,
): Promise<BoundedFetchResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), limits.timeoutMs)
  try {
    const response = await fetchFn(url, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal,
    })
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false, reason: `status ${response.status}` }
    }
    if (response.url && !limits.acceptsFinalUrl(response.url)) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false, reason: `redirected to ${response.url}` }
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (!limits.acceptsContentType(contentType)) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false, reason: `content type ${contentType || '(none)'}` }
    }
    const declared = response.headers.get('content-length')
    if (declared !== null && Number(declared) > limits.maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      return { ok: false, reason: `content length ${declared} over ${limits.maxBytes}` }
    }
    const bytes = await readCapped(response, limits.maxBytes)
    if (!bytes) return { ok: false, reason: `body over ${limits.maxBytes} bytes` }
    return { ok: true, bytes, contentType }
  } catch (error) {
    if (controller.signal.aborted) {
      return { ok: false, reason: `timed out after ${limits.timeoutMs} ms` }
    }
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
  }
}
