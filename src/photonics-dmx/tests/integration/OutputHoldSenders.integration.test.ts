import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

type Packet = { atMs: number; payload: Record<number, number> }

/** What the sacn library is handed, with 1-based channels. */
const mockSacnPackets: Packet[] = []
/** What dmx-ts is handed for Art-Net, with 0-based channels. */
const mockArtNetPackets: Packet[] = []

jest.mock('sacn', () => ({
  Sender: jest.fn().mockImplementation(() => ({
    send: (packet: { payload: Record<number, number> }) => {
      mockSacnPackets.push({ atMs: Date.now(), payload: { ...packet.payload } })
      return Promise.resolve()
    },
    close: () => {},
  })),
}))

jest.mock('dmx-ts', () => {
  const socket = () => ({
    on: () => {},
    removeAllListeners: () => {},
    close: () => {},
    send: () => {},
  })
  class DMX {
    async addUniverse(): Promise<unknown> {
      return {
        update: (channels: Record<number, number>) => {
          mockArtNetPackets.push({ atMs: Date.now(), payload: { ...channels } })
        },
      }
    }
    removeAllListeners(): void {}
    async close(): Promise<void> {}
  }
  class ArtnetDriver {
    dmxnet = { listener4: socket(), socket: socket() }
    universe = { interval: undefined, socket: socket() }
  }
  return { DMX, ArtnetDriver, EnttecUSBDMXProDriver: class {} }
})

import { SenderManager } from '../../controllers/SenderManager'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { OutputPacing } from '../../controllers/outputPacing'
import {
  artNetBaseRefreshIntervalMs,
  hzToThrottleIntervalMs,
} from '../../../shared/dmxOutputRefresh'
import { createMockLightingConfig, createMockRGBIP, rgbLight } from '../helpers/testFixtures'

const HZ = 44
const SEND_INTERVAL_MS = hzToThrottleIntervalMs(HZ)

let senders: SenderManager
let publisher: DmxPublisher
let master: MasterOutputState
let faultHold: OutputFaultHold
let tick = 0

/**
 * One RGB par on real sACN and Art-Net senders at 44 Hz. The publisher passes every frame on as it
 * comes, so between sends each sender's throttle holds the newest lit frame.
 */
async function rigOnSacnAndArtNet(): Promise<void> {
  const pacing = new OutputPacing()
  senders = new SenderManager(
    { broadcaster: { emit: () => {} }, hasReceivers: () => false },
    pacing,
  )
  await senders.enableSender('sacn', 'sacn', { sender: 'sacn', universe: 1, maxOutputRate: HZ })
  await senders.enableSender('artnet', 'artnet', {
    sender: 'artnet',
    host: '127.0.0.1',
    universe: 0,
    base_refresh_interval: artNetBaseRefreshIntervalMs(HZ),
    maxOutputRate: HZ,
  })
  master = new MasterOutputState()
  faultHold = new OutputFaultHold()
  publisher = new DmxPublisher(senders, null, new StrobeStateManager(master), {
    masterOutput: master,
    faultHold,
    outputPacing: pacing,
  })
  publisher.updateActiveRigs([
    {
      id: 'rig',
      name: 'Rig',
      active: true,
      config: createMockLightingConfig({
        frontLights: [
          rgbLight({ id: 'a1', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } }),
        ],
      }),
    },
  ])
}

/** The red level of the next look, a new one every call. */
const nextRed = (): number => 100 + (tick++ % 150)

/** Publishes a look that changes every 10 ms tick for `ms`, as a show does. */
async function publishFor(ms: number): Promise<void> {
  for (let step = 0; step < ms / 10; step++) {
    publisher.publish(new Map([['a1', createMockRGBIP({ red: nextRed(), intensity: 255 })]]))
    await jest.advanceTimersByTimeAsync(10)
  }
}

const isZeroUniverse = (payload: Record<number, number> | undefined): boolean =>
  !!payload &&
  Object.keys(payload).length === 512 &&
  Object.values(payload).every((value) => value === 0)

/** The dimmer and red sit on DMX channels 1 and 2, which Art-Net is handed as keys 0 and 1. */
const libraries = [
  { name: 'sACN', packets: mockSacnPackets, dimmerKey: 1, redKey: 2 },
  { name: 'Art-Net', packets: mockArtNetPackets, dimmerKey: 0, redKey: 1 },
]

const takes = [
  {
    name: 'the master blackout',
    take: (): void => master.setBlackout(true),
    release: (): void => master.setBlackout(false),
  },
  {
    name: 'the output hold for a session end',
    take: (): void => faultHold.setHeld(true, 'sessionEnd'),
    release: (): void => faultHold.setHeld(false, 'sessionEnd'),
  },
]

beforeEach(() => {
  jest.useFakeTimers()
  // The sender throttle reads a clock of 0 as never sent.
  jest.advanceTimersByTime(1000)
  mockSacnPackets.length = 0
  mockArtNetPackets.length = 0
  tick = 0
})

afterEach(async () => {
  publisher.shutdown()
  const stopping = senders.shutdown()
  await jest.advanceTimersByTimeAsync(500)
  await stopping
  jest.useRealTimers()
})

describe.each(takes)('$name on real sACN and Art-Net senders', ({ take, release }) => {
  describe.each(libraries)('the $name library', ({ packets, dimmerKey, redKey }) => {
    it('holds the zero universe as its last frame by the time the hold is taken', async () => {
      await rigOnSacnAndArtNet()
      await publishFor(200)
      const red = nextRed()
      publisher.publish(new Map([['a1', createMockRGBIP({ red, intensity: 255 })]]))
      // The newest look waits in the sender's throttle.
      expect(packets.at(-1)?.payload[redKey]).not.toBe(red)

      take()

      expect(isZeroUniverse(packets.at(-1)?.payload)).toBe(true)
    })

    it('gets only zero universes, repeated, while the hold stays', async () => {
      await rigOnSacnAndArtNet()
      await publishFor(200)
      publisher.publish(new Map([['a1', createMockRGBIP({ red: nextRed(), intensity: 255 })]]))
      const takenAt = packets.length
      take()

      await publishFor(500)

      const held = packets.slice(takenAt)
      expect(held.filter((packet) => !isZeroUniverse(packet.payload))).toEqual([])
      expect(held.length).toBeGreaterThanOrEqual(500 / SEND_INTERVAL_MS - 1)
    })

    it('brings the look back on release at no more than the send rate', async () => {
      await rigOnSacnAndArtNet()
      await publishFor(200)
      take()
      await publishFor(200)
      const releasedAt = packets.length

      release()
      await publishFor(300)

      const after = packets.slice(releasedAt)
      expect(after.at(-1)?.payload[dimmerKey]).toBe(255)
      expect(after.at(-1)?.payload[redKey]).toBeGreaterThanOrEqual(100)
      const sent = [packets[releasedAt - 1], ...after]
      for (let i = 1; i < sent.length; i++) {
        expect(sent[i].atMs - sent[i - 1].atMs).toBeGreaterThanOrEqual(SEND_INTERVAL_MS)
      }
    })
  })
})
