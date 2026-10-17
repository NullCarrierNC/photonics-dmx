/** IPC events as Electron hands them to main, from a Photonics page or from some other frame. */
import { EventEmitter } from 'node:events'

/** The entry page of the built renderer. */
export const RENDERER_PAGE_URL = 'photonics://renderer/index.html'

type FromFrame = { senderFrame: { url: string } | null }

/** An event sent by a Photonics page, carrying `fields` as well. */
export function rendererEvent(): FromFrame
export function rendererEvent<T extends object>(fields: T): T & FromFrame
export function rendererEvent(fields: object = {}): FromFrame {
  return { ...fields, senderFrame: { url: RENDERER_PAGE_URL } }
}

/** An event sent by a frame showing `url`, carrying `fields` as well. */
export function eventFromPage<T extends object>(url: string, fields?: T): T & FromFrame
export function eventFromPage(url: string, fields: object = {}): FromFrame {
  return { ...fields, senderFrame: { url } }
}

/** `handler` reached by a Photonics page: each event it gets carries the page's frame. */
export function calledFromRenderer<A extends unknown[], R>(
  handler: (event: unknown, ...args: A) => R,
): (event: unknown, ...args: A) => R {
  return (event, ...args) => handler(withRendererFrame(event), ...args)
}

/** `event` with the page's frame and web contents, unless the test gave it its own. */
function withRendererFrame(event: unknown): object {
  const fields = typeof event === 'object' && event !== null ? event : {}
  return { senderFrame: { url: RENDERER_PAGE_URL }, sender: new EventEmitter(), ...fields }
}
