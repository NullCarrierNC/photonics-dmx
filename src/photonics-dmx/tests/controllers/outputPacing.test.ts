import { afterEach, describe, expect, it } from '@jest/globals'
import {
  firstFlashMs,
  getDmxOutputRateHz,
  setDmxPublisherRateHz,
  setWireOutputRateHz,
  shortestShownMs,
} from '../../controllers/outputPacing'

describe('outputPacing', () => {
  afterEach(() => {
    setDmxPublisherRateHz(0)
    setWireOutputRateHz(0)
  })

  it('takes two sends when the wire is slower than the frames', () => {
    expect(shortestShownMs(10, 40)).toBe(50)
  })

  it('takes two frames when the wire keeps up', () => {
    expect(shortestShownMs(30, 44)).toBe(60)
  })

  it('takes two frames when the publisher sends every frame', () => {
    expect(shortestShownMs(10, 0)).toBe(20)
  })

  it('lights a first flash for its frame, one send and the shortest flash', () => {
    expect(firstFlashMs(10, 40)).toBe(85)
  })

  it('lights a first flash for its frame and the shortest flash when every frame is sent', () => {
    expect(firstFlashMs(10, 0)).toBe(30)
  })

  it('records a rate of 0 or below as sending every frame', () => {
    setDmxPublisherRateHz(44)
    expect(getDmxOutputRateHz()).toBe(44)
    setDmxPublisherRateHz(-1)
    expect(getDmxOutputRateHz()).toBe(0)
  })

  it('reaches the wire at the slower of the publisher and the slowest output', () => {
    setDmxPublisherRateHz(44)
    setWireOutputRateHz(20)
    expect(getDmxOutputRateHz()).toBe(20)
    setWireOutputRateHz(0)
    expect(getDmxOutputRateHz()).toBe(44)
    setDmxPublisherRateHz(0)
    setWireOutputRateHz(15)
    expect(getDmxOutputRateHz()).toBe(15)
  })
})
