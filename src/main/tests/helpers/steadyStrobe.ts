import { expect } from '@jest/globals'

/** A white span on the wire, from its first white send to the next send that is not. */
export interface StrobeSpan {
  on: number
  off: number
}

/**
 * Holds a strobe to its rate over a window that starts on its first flash: each start-to-start
 * interval within one send of the period, each dark gap at least `shortestDarkMs` (two sends unless
 * given), and one flash for each period the window holds, give or take one at its edges. The first
 * interval is held to `firstIntervalMs`, which a first flash held longer than a lit half stretches.
 */
export function expectSteadyStrobe(
  spans: StrobeSpan[],
  {
    periodMs,
    sendMs,
    windowMs,
    firstIntervalMs = periodMs,
    shortestDarkMs = 2 * sendMs,
  }: {
    periodMs: number
    sendMs: number
    windowMs: number
    firstIntervalMs?: number
    shortestDarkMs?: number
  },
): void {
  const flashes = windowMs / periodMs
  expect(spans.length).toBeGreaterThanOrEqual(Math.floor(flashes) - 1)
  expect(spans.length).toBeLessThanOrEqual(Math.ceil(flashes) + 1)
  for (const [i, span] of spans.slice(1).entries()) {
    const expectedMs = i === 0 ? firstIntervalMs : periodMs
    const intervalMs = span.on - spans[i].on
    expect(intervalMs).toBeGreaterThanOrEqual(expectedMs - sendMs)
    expect(intervalMs).toBeLessThanOrEqual(expectedMs + sendMs)
    expect(span.on - spans[i].off).toBeGreaterThanOrEqual(shortestDarkMs)
  }
}
