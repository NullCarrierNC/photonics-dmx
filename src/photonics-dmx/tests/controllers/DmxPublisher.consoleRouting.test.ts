import { describe, expect, it } from '@jest/globals'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { fakeSenderManager } from '../helpers/fakeSenderManager'
import { createMockLightingConfig, rgbLight } from '../helpers/testFixtures'
import type { DmxRig, RGBIO, WireSenderId } from '../../types'

const lit = (): RGBIO => ({
  red: 255,
  green: 255,
  blue: 255,
  intensity: 255,
  opacity: 1,
  blendMode: 'replace',
})

function lastBufferFor(
  sender: ReturnType<typeof fakeSenderManager>,
  wire: WireSenderId,
): Record<number, number> | undefined {
  const calls = sender.send.mock.calls.filter(([id]) => id === wire)
  return calls.at(-1)?.[1] as Record<number, number> | undefined
}

/** Rig A on sACN with a pinned channel 8, rig B on Art-Net with its blue on channel 8. */
function twoRigs(): { rigA: DmxRig; rigB: DmxRig } {
  return {
    rigA: {
      id: 'A',
      name: 'Rig A',
      active: true,
      outputs: ['sacn'],
      config: createMockLightingConfig({
        frontLights: [
          rgbLight({
            id: 'a1',
            channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
            extraChannels: [{ type: 'fixed', channel: 8, value: 200 }],
          }),
        ],
      }),
    },
    rigB: {
      id: 'B',
      name: 'Rig B',
      active: true,
      outputs: ['artnet'],
      config: createMockLightingConfig({
        frontLights: [
          rgbLight({ id: 'b1', channels: { masterDimmer: 5, red: 6, green: 7, blue: 8 } }),
        ],
      }),
    },
  }
}

describe('DmxPublisher console output routing', () => {
  it("sends the console buffer to its rig's sender and none of it to another rig's", () => {
    const { rigA, rigB } = twoRigs()
    const sender = fakeSenderManager({ getEnabledWireSenders: () => ['sacn', 'artnet'] })
    const publisher = new DmxPublisher(sender, null, new StrobeStateManager())
    publisher.updateActiveRigs([rigA, rigB])
    publisher.publish(new Map([['a1', lit()]]))

    publisher.setManualBuffer({ 1: 255, 8: 200 }, rigA)

    expect(lastBufferFor(sender, 'sacn')).toEqual({ 1: 255, 8: 200 })
    expect(lastBufferFor(sender, 'artnet')).toBeUndefined()
    publisher.shutdown()
  })

  it("zeroes the channels another rig's sender last carried, once", () => {
    const { rigA, rigB } = twoRigs()
    const sender = fakeSenderManager({ getEnabledWireSenders: () => ['sacn', 'artnet'] })
    const publisher = new DmxPublisher(sender, null, new StrobeStateManager())
    publisher.updateActiveRigs([rigA, rigB])
    publisher.publish(new Map([['b1', lit()]]))
    expect(lastBufferFor(sender, 'artnet')).toEqual({ 5: 255, 6: 255, 7: 255, 8: 255 })

    publisher.setManualBuffer({}, rigA)
    const artnetSends = sender.send.mock.calls.filter(([id]) => id === 'artnet').length
    publisher.setManualBuffer({ 1: 255, 8: 200 }, rigA)

    expect(lastBufferFor(sender, 'artnet')).toEqual({ 5: 0, 6: 0, 7: 0, 8: 0 })
    expect(sender.send.mock.calls.filter(([id]) => id === 'artnet')).toHaveLength(artnetSends)
    publisher.shutdown()
  })

  it('sends the console buffer to every enabled sender for a rig with no outputs listed', () => {
    const sender = fakeSenderManager({ getEnabledWireSenders: () => ['sacn', 'artnet'] })
    const publisher = new DmxPublisher(sender, null, new StrobeStateManager())

    publisher.setManualBuffer({ 1: 90 }, { outputs: undefined })

    expect(lastBufferFor(sender, 'sacn')).toEqual({ 1: 90 })
    expect(lastBufferFor(sender, 'artnet')).toEqual({ 1: 90 })
    publisher.shutdown()
  })

  it("re-sends the console buffer on its rig's routing when the master output changes", () => {
    const { rigA, rigB } = twoRigs()
    const master = new MasterOutputState()
    const sender = fakeSenderManager({ getEnabledWireSenders: () => ['sacn', 'artnet'] })
    const publisher = new DmxPublisher(sender, null, new StrobeStateManager(), {
      masterOutput: master,
    })
    publisher.updateActiveRigs([rigA, rigB])
    publisher.setManualBuffer({ 1: 255 }, rigA)

    master.setBlackout(true)
    publisher.refreshOutput()
    master.setBlackout(false)
    publisher.refreshOutput()

    expect(lastBufferFor(sender, 'sacn')).toEqual({ 1: 255 })
    expect(lastBufferFor(sender, 'artnet')).toBeUndefined()
    publisher.shutdown()
  })

  it('drops a console channel that is not a whole number', () => {
    const sender = fakeSenderManager()
    const publisher = new DmxPublisher(sender, null, new StrobeStateManager())

    publisher.setManualBuffer({ 1.5: 200, 2: 100 }, { outputs: undefined })

    expect(lastBufferFor(sender, 'sacn')).toEqual({ 2: 100 })
    publisher.shutdown()
  })
})
