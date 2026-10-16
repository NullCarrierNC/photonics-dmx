import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { StrobeStopHold } from '../../controllers/strobeStopHold'
import { monotonicNowMs } from '../../../shared/time'

describe('StrobeStopHold', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('stops at once when the hold has passed', () => {
    const hold = new StrobeStopHold()
    const stop = jest.fn()
    const startedAt = monotonicNowMs()
    jest.advanceTimersByTime(60)

    hold.stopAfter(startedAt, 55, stop)

    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('stops once the hold has passed since the start', () => {
    const hold = new StrobeStopHold()
    const stop = jest.fn()
    const startedAt = monotonicNowMs()
    jest.advanceTimersByTime(4)

    hold.stopAfter(startedAt, 55, stop)
    jest.advanceTimersByTime(50)
    expect(stop).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1)
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('leaves a waiting stop to land once', () => {
    const hold = new StrobeStopHold()
    const first = jest.fn()
    const second = jest.fn()
    const startedAt = monotonicNowMs()

    hold.stopAfter(startedAt, 55, first)
    hold.stopAfter(startedAt, 55, second)
    jest.advanceTimersByTime(55)

    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
  })

  it('drops a cancelled stop', () => {
    const hold = new StrobeStopHold()
    const stop = jest.fn()

    hold.stopAfter(monotonicNowMs(), 55, stop)
    hold.cancel()
    jest.advanceTimersByTime(100)

    expect(stop).not.toHaveBeenCalled()
  })
})
