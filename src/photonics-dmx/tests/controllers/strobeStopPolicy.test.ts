import { describe, expect, it } from '@jest/globals'
import { StrobeRefusal, reholdsFor, stopHoldUntil } from '../../controllers/strobeStopPolicy'

describe('stopHoldUntil', () => {
  it('holds a strobe that lit nothing for the first flash from its start', () => {
    expect(stopHoldUntil(1000, null, 78)).toBe(1078)
  })

  it('holds a flash for the first flash from when it reaches its level', () => {
    expect(stopHoldUntil(1000, { litAt: 1200, fadeInMs: 30 }, 78)).toBe(1308)
  })

  it('lands as a flash due to turn dark first turns dark', () => {
    expect(stopHoldUntil(1000, { litAt: 1200, fadeInMs: 0, litUntil: 1245 }, 78)).toBe(1245)
  })
})

describe('reholdsFor', () => {
  it.each([
    [null, null, false],
    [null, 1050, true],
    [1000, 1000, false],
    [1000, 1050, true],
    [1000, null, false],
  ])('a stop that saw %p and finds %p holds again: %p', (seenAt, litAt, expected) => {
    expect(reholdsFor(seenAt, litAt)).toBe(expected)
  })
})

describe('StrobeRefusal', () => {
  it('keeps a strobe named while strobes are disabled off once they are back on', () => {
    const refusal = new StrobeRefusal<string>()

    expect(refusal.allows('fast', false)).toBe(false)
    expect(refusal.allows('fast', true)).toBe(false)
  })

  it('lets another strobe run and ends the refusal', () => {
    const refusal = new StrobeRefusal<string>()
    refusal.refuse('fast')

    expect(refusal.allows('slow', true)).toBe(true)
    expect(refusal.allows('fast', true)).toBe(true)
  })

  it('lets the refused strobe run once cleared', () => {
    const refusal = new StrobeRefusal<string>()
    refusal.refuse('fast')
    refusal.clear()

    expect(refusal.allows('fast', true)).toBe(true)
  })
})
