import { afterEach, describe, expect, it } from '@jest/globals'
import {
  getDmxOutputRateHz,
  setDmxOutputRateHz,
  shortestShownMs,
} from '../../controllers/outputPacing'

describe('outputPacing', () => {
  afterEach(() => setDmxOutputRateHz(0))

  it('takes two sends when the wire is slower than the frames', () => {
    expect(shortestShownMs(10, 40)).toBe(50)
  })

  it('takes two frames when the wire keeps up', () => {
    expect(shortestShownMs(30, 44)).toBe(60)
  })

  it('takes two frames when the publisher sends every frame', () => {
    expect(shortestShownMs(10, 0)).toBe(20)
  })

  it('records a rate of 0 or below as sending every frame', () => {
    setDmxOutputRateHz(44)
    expect(getDmxOutputRateHz()).toBe(44)
    setDmxOutputRateHz(-1)
    expect(getDmxOutputRateHz()).toBe(0)
  })
})
