import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { SenderManager } from '../../controllers/SenderManager'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { OutputPacing, firstFlashMs, shortestShownMs } from '../../controllers/outputPacing'
import type { DmxRig, RGBIO, SenderConfig } from '../../types'
import { createMockLightingConfig, rgbLight } from '../helpers/testFixtures'

type Packet = { ms: number; payload: Record<number, number> }

/** Every packet the sACN library was asked to send, across every socket it opened. */
const mockSacnPackets: Packet[] = []

jest.mock('sacn', () => ({
  Sender: jest.fn(() => ({
    send: async (packet: { payload: Record<number, number> }) => {
      mockSacnPackets.push({ ms: performance.now(), payload: { ...packet.payload } })
    },
    close: () => {},
  })),
}))

const FRAME_MS = 10

const rig: DmxRig = {
  id: 'rig-1',
  name: 'Rig',
  active: true,
  config: createMockLightingConfig({
    frontLights: [
      rgbLight({ id: 'front-1', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } }),
    ],
  }),
}

const white: RGBIO = {
  red: 255,
  green: 255,
  blue: 255,
  intensity: 255,
  opacity: 1,
  blendMode: 'replace',
}
const dark: RGBIO = { ...white, red: 0, green: 0, blue: 0, intensity: 0 }

function sacnAt(hz: number): SenderConfig {
  return { sender: 'sacn', universe: 1, maxOutputRate: hz, minRefreshRate: hz }
}

function isLit(packet: Packet): boolean {
  return (packet.payload[1] ?? 0) > 0 && (packet.payload[2] ?? 0) > 0
}

/** How long each flash stays on the wire, from its first lit packet to the next dark one. */
function flashSpansMs(packets: Packet[]): number[] {
  const spans: number[] = []
  let litSince: number | null = null
  for (const packet of packets) {
    if (isLit(packet)) {
      litSince ??= packet.ms
    } else if (litSince !== null) {
      spans.push(packet.ms - litSince)
      litSince = null
    }
  }
  return spans
}

describe('Output pacing with a slow sACN output', () => {
  let mgr: SenderManager
  let publisher: DmxPublisher
  let pacing: OutputPacing

  /** Draws one frame a frame interval, lit while `litAt` says so, for `durationMs`. */
  async function drawFrames(durationMs: number, litAt: (ms: number) => boolean): Promise<void> {
    for (let ms = 0; ms < durationMs; ms += FRAME_MS) {
      publisher.publish(new Map([['front-1', litAt(ms) ? white : dark]]))
      jest.advanceTimersByTime(FRAME_MS)
      await Promise.resolve()
    }
  }

  beforeEach(() => {
    jest.useFakeTimers()
    mockSacnPackets.length = 0
    pacing = new OutputPacing()
    mgr = new SenderManager({ broadcaster: { emit: () => {} }, hasReceivers: () => false }, pacing)
    publisher = new DmxPublisher(mgr, null, new StrobeStateManager(), {
      faultHold: new OutputFaultHold(),
      outputRateHz: 44,
      outputPacing: pacing,
    })
    publisher.updateActiveRigs([rig])
  })

  afterEach(async () => {
    publisher.shutdown()
    await mgr.shutdown()
    jest.useRealTimers()
  })

  it('puts a strobe command lit for the first flash on a 10 Hz output at every phase', async () => {
    await mgr.enableSender('sacn', 'sacn', sacnAt(10))
    const flashMs = firstFlashMs(FRAME_MS, pacing.outputRateHz())

    const missedPhases: number[] = []
    for (let phase = 0; phase < 115; phase += 2.3) {
      await drawFrames(400, () => false)
      const sentBefore = mockSacnPackets.length
      await drawFrames(800, (ms) => ms >= phase && ms < phase + flashMs)
      if (!mockSacnPackets.slice(sentBefore).some(isLit)) missedPhases.push(phase)
    }

    expect(missedPhases).toEqual([])
  })

  it('shows every held Medium flash on a 20 Hz output for two of its sends', async () => {
    const outputHz = 20
    await mgr.enableSender('sacn', 'sacn', sacnAt(outputHz))
    const mediumHalfMs = 62.5
    const halfMs = Math.max(mediumHalfMs, shortestShownMs(FRAME_MS, pacing.outputRateHz()))
    const isLitHalf = (ms: number): boolean => Math.floor(ms / halfMs) % 2 === 0

    await drawFrames(400, () => false)
    const sentBefore = mockSacnPackets.length
    let commanded = 0
    let wasLit = false
    for (let ms = 0; ms < 3000; ms += FRAME_MS) {
      const lit = isLitHalf(ms)
      if (lit && !wasLit) commanded++
      wasLit = lit
    }
    await drawFrames(3000, isLitHalf)
    await drawFrames(400, () => false)

    const spans = flashSpansMs(mockSacnPackets.slice(sentBefore))
    expect(spans).toHaveLength(commanded)
    expect(Math.min(...spans)).toBeGreaterThanOrEqual(2 * (1000 / outputHz))
  })

  // The shortest half a 10 ms frame strobe holds at each output rate, and its flashes in 3 s.
  it.each([
    [44, 30, 50],
    [25, 50, 30],
    [20, 60, 25],
    [10, 110, 14],
  ])(
    'puts every half of a strobe running at its shortest half on a %i Hz output, %i ms, as %i flashes',
    async (outputHz, halfMs, flashes) => {
      await mgr.enableSender('sacn', 'sacn', sacnAt(outputHz))
      const isLitHalf = (ms: number): boolean => Math.floor(ms / halfMs) % 2 === 0
      const runMs = 3000

      await drawFrames(400, () => false)
      const sentBefore = mockSacnPackets.length
      await drawFrames(runMs, isLitHalf)
      await drawFrames(400, () => false)

      const spans = flashSpansMs(mockSacnPackets.slice(sentBefore))
      expect(spans).toHaveLength(flashes)
    },
  )

  it('paces to the slowest enabled output and back to the publisher once it is off', async () => {
    expect(pacing.outputRateHz()).toBe(44)

    await mgr.enableSender('sacn', 'sacn', sacnAt(10))
    expect(pacing.outputRateHz()).toBe(10)

    await mgr.restartSender('sacn', sacnAt(25))
    expect(pacing.outputRateHz()).toBe(25)

    await mgr.disableSender('sacn')
    expect(pacing.outputRateHz()).toBe(44)
  })
})
