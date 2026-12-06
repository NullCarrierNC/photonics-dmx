import { describe, expect, it } from '@jest/globals'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import {
  OutputPacing,
  firstFlashMs,
  shortestShownMs,
  shortestStrobeHalfMs,
} from '../../controllers/outputPacing'
import { fakeSenderManager } from '../helpers/fakeSenderManager'

describe('outputPacing', () => {
  it('takes two sends when the wire is slower than the frames', () => {
    expect(shortestShownMs(10, 40)).toBe(50)
  })

  it('takes two frames when the wire keeps up', () => {
    expect(shortestShownMs(30, 44)).toBe(60)
  })

  it('takes two frames when the publisher sends every frame', () => {
    expect(shortestShownMs(10, 0)).toBe(20)
  })

  it('holds a running strobe half for the fewest whole frames longer than one send', () => {
    expect(shortestStrobeHalfMs(10, 44)).toBe(30)
    expect(shortestStrobeHalfMs(10, 40)).toBe(30)
    expect(shortestStrobeHalfMs(10, 50)).toBe(30)
    expect(shortestStrobeHalfMs(10, 25)).toBe(50)
    expect(shortestStrobeHalfMs(10, 20)).toBe(60)
    expect(shortestStrobeHalfMs(10, 10)).toBe(110)
  })

  it('holds a running strobe half for two frames when the wire keeps up', () => {
    expect(shortestStrobeHalfMs(10, 120)).toBe(20)
    expect(shortestStrobeHalfMs(30, 44)).toBe(60)
  })

  it('holds a running strobe half for two frames when the publisher sends every frame', () => {
    expect(shortestStrobeHalfMs(10, 0)).toBe(20)
  })

  it('lights a first flash for its frame, one send and the shortest flash', () => {
    expect(firstFlashMs(10, 40)).toBe(85)
  })

  it('lights a first flash for its frame and the shortest flash when every frame is sent', () => {
    expect(firstFlashMs(10, 0)).toBe(30)
  })

  it('records a rate of 0 or below as sending every frame', () => {
    const pacing = new OutputPacing()
    pacing.setPublisherRateHz(44)
    expect(pacing.outputRateHz()).toBe(44)
    pacing.setPublisherRateHz(-1)
    expect(pacing.outputRateHz()).toBe(0)
  })

  it('reaches the wire at the slower of the publisher and the slowest output', () => {
    const pacing = new OutputPacing()
    pacing.setPublisherRateHz(44)
    pacing.setWireRateHz(20)
    expect(pacing.outputRateHz()).toBe(20)
    pacing.setWireRateHz(0)
    expect(pacing.outputRateHz()).toBe(44)
    pacing.setPublisherRateHz(0)
    pacing.setWireRateHz(15)
    expect(pacing.outputRateHz()).toBe(15)
  })

  it('leaves no publisher rate behind once its publisher shuts down', () => {
    const pacing = new OutputPacing()
    const publisher = new DmxPublisher(
      fakeSenderManager(),
      new LightStateManager(),
      new StrobeStateManager(),
      { faultHold: new OutputFaultHold(), outputRateHz: 44, outputPacing: pacing },
    )
    publisher.shutdown()

    expect(pacing.outputRateHz()).toBe(0)
  })
})
