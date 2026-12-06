/**
 * The master blackout over the whole publish path: chain mode, two wires with routing, the rate
 * governor and the output delay on.
 */
import { describe, expect, it } from '@jest/globals'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { OutputPacing } from '../../controllers/outputPacing'
import { fakeSenderManager } from '../helpers/fakeSenderManager'
import { ManualPublisherTiming } from '../helpers/manualPublisherTiming'
import { createMockLightingConfig, rgbLight } from '../helpers/testFixtures'
import type { DmxRig, RGBIO, WireSenderId } from '../../types'

const red = (value: number): RGBIO => ({
  red: value,
  green: 0,
  blue: 0,
  intensity: 255,
  opacity: 1,
  blendMode: 'replace',
})

/** Lets the chains' coalesced publish and the strobe and accessory microtasks run. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

/** Rig A on every wire with a pinned channel, rig B on Art-Net only. */
const RIG_A: DmxRig = {
  id: 'A',
  name: 'A',
  active: true,
  config: createMockLightingConfig({
    frontLights: [
      rgbLight({
        id: 'a1',
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
        extraChannels: [{ type: 'fixed', channel: 8, value: 200 }],
      }),
    ],
  }),
}
const RIG_B: DmxRig = {
  id: 'B',
  name: 'B',
  active: true,
  outputs: ['artnet'],
  config: createMockLightingConfig({
    frontLights: [
      rgbLight({ id: 'b1', channels: { masterDimmer: 20, red: 21, green: 22, blue: 23 } }),
    ],
  }),
}

const isZeroUniverse = (buffer: Record<number, number>): boolean =>
  Object.keys(buffer).length === 512 && Object.values(buffer).every((value) => value === 0)

function setup(master: MasterOutputState) {
  const timing = new ManualPublisherTiming()
  const sender = fakeSenderManager({
    getEnabledWireSenders: () => ['sacn', 'artnet'],
    isIpcEnabled: () => true,
  })
  const fault = new OutputFaultHold()
  const strobe = new StrobeStateManager()
  const publisher = new DmxPublisher(sender, null, strobe, {
    outputPacing: new OutputPacing(),
    faultHold: fault,
    masterOutput: master,
    outputRateHz: 40,
    timing,
    getLagCompensationMs: () => 100,
  })
  publisher.updateActiveRigs([RIG_A, RIG_B])
  const chainA = new LightStateManager()
  const chainB = new LightStateManager()
  publisher.setRigChains([
    { rigId: 'A', lightStateManager: chainA },
    { rigId: 'B', lightStateManager: chainB },
  ])
  const lastOn = (wire: WireSenderId): Record<number, number> | undefined =>
    sender.send.mock.calls.filter(([id]) => id === wire).at(-1)?.[1]
  return { publisher, sender, fault, strobe, timing, chainA, chainB, lastOn }
}

describe('DmxPublisher blackout over the whole publish path', () => {
  it('zeroes every wire, sends only zeros on any path, and sends the look on release', async () => {
    const master = new MasterOutputState()
    const { publisher, sender, fault, strobe, timing, chainA, chainB, lastOn } = setup(master)
    for (let i = 0; i < 5; i++) {
      chainA.setLightState('a1', red(200 + i))
      chainA.publishLightStates()
      chainB.setLightState('b1', red(100 + i))
      chainB.publishLightStates()
      await flush()
      timing.advance(10)
    }
    timing.advance(200)
    sender.send.mockClear()

    master.setBlackout(true)

    expect(sender.send.mock.calls.map(([wire]) => wire)).toEqual(['sacn', 'artnet'])
    expect(sender.send.mock.calls.every(([, buffer]) => isZeroUniverse(buffer))).toBe(true)
    sender.send.mockClear()
    sender.sendIpc.mockClear()

    // Everything that publishes, while the blackout holds.
    chainA.setLightState('a1', red(250))
    chainA.publishLightStates()
    await flush()
    strobe.setActive('fast', 'net')
    await flush()
    master.setDimmerPercent(40)
    master.setStrobeOutputEnabled(false)
    master.setStrobeOutputEnabled(true)
    master.setAccessoriesOutputEnabled(false)
    master.setAccessoriesOutputEnabled(true)
    publisher.updateActiveRigs([RIG_A])
    publisher.updateActiveRigs([RIG_A, RIG_B])
    publisher.setManualBuffer({ 1: 255 }, { outputs: undefined })
    publisher.clearManualBuffer()
    fault.setHeld(true)
    const zerosFromTheFault = sender.send.mock.calls.length
    fault.setHeld(false)
    publisher.setOutputRateHz(10)
    timing.advance(1000)
    await flush()

    expect(sender.send.mock.calls.length).toBe(zerosFromTheFault)
    expect(sender.send.mock.calls.every(([, buffer]) => isZeroUniverse(buffer))).toBe(true)
    for (const [payload] of sender.sendIpc.mock.calls) {
      expect(payload.kind).toBe('manual')
      expect(payload.kind === 'manual' && isZeroUniverse(payload.buffer)).toBe(true)
    }
    sender.send.mockClear()

    master.setBlackout(false)

    // The chains' look as it is now, under the level moved during the blackout, on every wire.
    expect(lastOn('sacn')).toMatchObject({ 1: 102, 2: 250, 8: 200 })
    expect(lastOn('artnet')).toMatchObject({ 1: 102, 2: 250, 8: 200, 20: 102, 21: 104 })
    publisher.shutdown()
  })

  it('built while blacked out, sends nothing until the release', async () => {
    const master = new MasterOutputState()
    master.setBlackout(true)
    const { publisher, sender, chainA, lastOn } = setup(master)
    chainA.setLightState('a1', red(200))
    chainA.publishLightStates()
    await flush()

    expect(sender.send).not.toHaveBeenCalled()
    expect(sender.sendIpc).not.toHaveBeenCalled()

    master.setBlackout(false)

    expect(lastOn('sacn')).toMatchObject({ 1: 255, 2: 200, 8: 200 })
    publisher.shutdown()
  })
})
