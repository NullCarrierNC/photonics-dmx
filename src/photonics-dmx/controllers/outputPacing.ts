/**
 * How quickly a change can reach the rig: the sequencer renders one frame per clock tick, the DMX
 * publisher sends at most its output rate and each wire output at most its own. Both rates are
 * recorded here, so cue graphs can size flashes to what the slowest output shows.
 */

let publisherRateHz = 0
let wireOutputRateHz = 0

function rateOrZero(hz: number): number {
  return Number.isFinite(hz) && hz > 0 ? hz : 0
}

/** Records the rate the DMX publisher sends at. 0 or less when it sends every frame. */
export function setDmxPublisherRateHz(hz: number): void {
  publisherRateHz = rateOrZero(hz)
}

/** The rate the DMX publisher sends at, 0 when it sends every frame. */
export function getDmxPublisherRateHz(): number {
  return publisherRateHz
}

/** Records the slowest rate among the enabled wire outputs. 0 or less when none paces itself. */
export function setWireOutputRateHz(hz: number): void {
  wireOutputRateHz = rateOrZero(hz)
}

/** The publisher rate and the slowest wire output rate, each 0 when it sends every frame. */
export interface OutputPacing {
  publisherHz: number
  wireHz: number
}

/** Records both rates at once and returns the ones held before, for a run to put back. */
export function setOutputPacing(pacing: OutputPacing): OutputPacing {
  const before = { publisherHz: publisherRateHz, wireHz: wireOutputRateHz }
  publisherRateHz = rateOrZero(pacing.publisherHz)
  wireOutputRateHz = rateOrZero(pacing.wireHz)
  return before
}

/** The slowest rate a frame reaches the wire at, 0 when every frame is sent. */
export function getDmxOutputRateHz(): number {
  if (publisherRateHz > 0 && wireOutputRateHz > 0) {
    return Math.min(publisherRateHz, wireOutputRateHz)
  }
  return publisherRateHz || wireOutputRateHz
}

/**
 * The shortest a light can hold one state and still be seen: a frame to start in and a frame to
 * be shown in, and two sends to reach the fixture.
 */
export function shortestShownMs(frameIntervalMs: number, outputRateHz: number): number {
  const sendIntervalMs = outputRateHz > 0 ? 1000 / outputRateHz : 0
  return Math.max(frameIntervalMs * 2, sendIntervalMs * 2)
}

/**
 * How long a strobe's first flash stays lit, counted from the strobe command: the frame it is drawn
 * in, a send the frame before can hold it back for, then the shortest flash. Each speed's first
 * lit half and a stop's hold last at least this long, so the flash reaches the wire whole.
 */
export function firstFlashMs(frameIntervalMs: number, outputRateHz: number): number {
  const sendIntervalMs = outputRateHz > 0 ? 1000 / outputRateHz : 0
  return frameIntervalMs + sendIntervalMs + shortestShownMs(frameIntervalMs, outputRateHz)
}
