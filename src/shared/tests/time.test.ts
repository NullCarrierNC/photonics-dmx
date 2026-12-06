import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { monotonicNowMs } from '../time'

describe('monotonicNowMs', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  it('advances by exactly the time Jest fake timers advance', () => {
    jest.useFakeTimers()
    const start = monotonicNowMs()

    jest.advanceTimersByTime(5000)

    expect(monotonicNowMs() - start).toBe(5000)
  })

  it('stands still while fake timers hold time', () => {
    jest.useFakeTimers()
    const start = monotonicNowMs()

    expect(monotonicNowMs()).toBe(start)
  })
})
