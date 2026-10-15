/**
 * How quickly a change can reach the rig: the sequencer renders one frame per clock tick and the
 * DMX publisher sends at most its output rate. The publisher records its rate here, so cue graphs
 * can size flashes to what the wire shows.
 */

let dmxOutputRateHz = 0

/** Records the rate the DMX publisher sends at. 0 or less when it sends every frame. */
export function setDmxOutputRateHz(hz: number): void {
  dmxOutputRateHz = Number.isFinite(hz) && hz > 0 ? hz : 0
}

/** The rate the DMX publisher sends at, 0 when it sends every frame. */
export function getDmxOutputRateHz(): number {
  return dmxOutputRateHz
}

/**
 * The shortest a light can hold one state and still be seen: a frame to start in and a frame to
 * be shown in, and two sends to reach the fixture.
 */
export function shortestShownMs(frameIntervalMs: number, outputRateHz: number): number {
  const sendIntervalMs = outputRateHz > 0 ? 1000 / outputRateHz : 0
  return Math.max(frameIntervalMs * 2, sendIntervalMs * 2)
}

/** From a strobe command, the frame its first flash is drawn in, then the shortest flash. */
export function firstFlashMs(frameIntervalMs: number, outputRateHz: number): number {
  return frameIntervalMs + shortestShownMs(frameIntervalMs, outputRateHz)
}
