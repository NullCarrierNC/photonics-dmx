/**
 * A shared-memory record of the main thread's heartbeat and of the synchronous call it is inside,
 * which the hang watchdog's worker reads while the main thread cannot answer.
 *
 * Layout: an Int32 heartbeat counter and label length, a Float64 start time on
 * {@link monotonicNow}, then the label bytes.
 */
import { TextDecoder, TextEncoder } from 'util'

export const MARKER_BUFFER_BYTES = 256

const HEARTBEAT = 0
const LABEL_LENGTH = 1
const LABEL_OFFSET = 32

export interface MarkerViews {
  ints: Int32Array
  startedAt: Float64Array
  label: Uint8Array
}

export function markerViews(buffer: SharedArrayBuffer): MarkerViews {
  return {
    ints: new Int32Array(buffer, 0, 2),
    startedAt: new Float64Array(buffer, 16, 1),
    label: new Uint8Array(buffer, LABEL_OFFSET, MARKER_BUFFER_BYTES - LABEL_OFFSET),
  }
}

/**
 * Milliseconds on the process's monotonic clock, which every thread reads alike and which does not
 * follow the wall clock.
 */
export function monotonicNow(): number {
  return Number(process.hrtime.bigint()) / 1e6
}

let views: MarkerViews | null = null
const encoder = new TextEncoder()

/** Point the marker at the watchdog's buffer, or detach it with null. */
export function attachMarkerBuffer(buffer: SharedArrayBuffer | null): void {
  views = buffer ? markerViews(buffer) : null
}

/** Count one turn of the main thread's event loop. */
export function beatHeart(): void {
  if (views) Atomics.add(views.ints, HEARTBEAT, 1)
}

/**
 * Record that the main thread is entering a synchronous call that could block, such as a native
 * driver call. The marker holds one call, so a mark inside a marked call replaces its label and the
 * inner clear leaves none. A no-op while no watchdog is running.
 */
export function markBlockingCall(label: string): void {
  if (!views) return
  views.startedAt[0] = monotonicNow()
  const { written } = encoder.encodeInto(label, views.label)
  Atomics.store(views.ints, LABEL_LENGTH, written)
}

/** Record that the call {@link markBlockingCall} named has returned. */
export function clearBlockingCall(): void {
  if (views) Atomics.store(views.ints, LABEL_LENGTH, 0)
}

export function readHeartbeat(v: MarkerViews): number {
  return Atomics.load(v.ints, HEARTBEAT)
}

/** The call the main thread is inside, or null when it is in none. */
export function readBlockingCall(v: MarkerViews): { label: string; startedAt: number } | null {
  const length = Atomics.load(v.ints, LABEL_LENGTH)
  if (length === 0) return null
  return {
    label: new TextDecoder().decode(v.label.slice(0, length)),
    startedAt: v.startedAt[0],
  }
}
