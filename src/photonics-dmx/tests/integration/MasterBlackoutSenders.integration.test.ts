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
  DMX_OUTPUT_REFRESH_RATE_HZ_DEFAULT,
  artNetBaseRefreshIntervalMs,
} from '../../../shared/dmxOutputRefresh'
import { createMockLightingConfig, createMockRGBIP, rgbLight } from '../helpers/testFixtures'

const HZ = DMX_OUTPUT_REFRESH_RATE_HZ_DEFAULT

let senders: SenderManager
let publisher: DmxPublisher
let master: MasterOutputState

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
  publisher = new DmxPublisher(senders, null, new StrobeStateManager(master), {
    masterOutput: master,
    faultHold: new OutputFaultHold(),
    outputPacing: pacing,
    outputRateHz: HZ,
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

/** Publishes a lit look every 10 ms tick for `ms`, as the light transition controller does. */
async function publishFor(ms: number): Promise<void> {
  for (let tick = 0; tick < ms / 10; tick++) {
    publisher.publish(
      new Map([['a1', createMockRGBIP({ red: 200 + (tick % 50), intensity: 255 })]]),
    )
    await jest.advanceTimersByTimeAsync(10)
  }
}

const isZeroUniverse = (payload: Record<number, number>): boolean =>
  Object.keys(payload).length === 512 && Object.values(payload).every((value) => value === 0)

const between = (packets: Packet[], fromMs: number, toMs: number): Packet[] =>
  packets.filter((packet) => packet.atMs >= fromMs && packet.atMs < toMs)

beforeEach(() => {
  jest.useFakeTimers()
  // The sender throttle reads a clock of 0 as never sent.
  jest.advanceTimersByTime(1000)
  mockSacnPackets.length = 0
  mockArtNetPackets.length = 0
})

afterEach(async () => {
  publisher.shutdown()
  const stopping = senders.shutdown()
  await jest.advanceTimersByTimeAsync(500)
  await stopping
  jest.useRealTimers()
})

describe('master blackout on real sACN and Art-Net senders', () => {
  it('keeps sending only zero universes while it holds, and the look on release', async () => {
    await rigOnSacnAndArtNet()
    await publishFor(200)
    expect(mockSacnPackets.at(-1)?.payload).toMatchObject({ 1: 255 })
    expect(mockArtNetPackets.at(-1)?.payload).toMatchObject({ 0: 255 })

    const heldFrom = Date.now()
    master.setBlackout(true)
    await publishFor(2000)
    const heldTo = Date.now()

    for (const packets of [mockSacnPackets, mockArtNetPackets]) {
      const held = between(packets, heldFrom, heldTo)
      expect(held.filter((packet) => !isZeroUniverse(packet.payload))).toEqual([])
      for (let windowMs = 0; windowMs < 2000; windowMs += 500) {
        const from = heldFrom + windowMs
        expect(between(held, from, from + 500).length).toBeGreaterThan(0)
      }
    }

    master.setBlackout(false)
    await publishFor(100)

    expect(mockSacnPackets.at(-1)?.payload).toMatchObject({ 1: 255 })
    expect(mockSacnPackets.at(-1)?.payload[2]).toBeGreaterThanOrEqual(200)
    expect(mockArtNetPackets.at(-1)?.payload).toMatchObject({ 0: 255 })
    expect(mockArtNetPackets.at(-1)?.payload[1]).toBeGreaterThanOrEqual(200)
  })
})
