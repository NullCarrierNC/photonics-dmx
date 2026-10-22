import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockLibrarySend = jest.fn<(packet: { payload: Record<number, number> }) => Promise<void>>()

jest.mock('sacn', () => ({
  Sender: jest.fn().mockImplementation(() => ({ send: mockLibrarySend, close: () => {} })),
}))

import { SacnSender } from '../../senders/SacnSender'
import type { SenderError } from '../../senders/BaseSender'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { fakeSenderManager } from '../helpers/fakeSenderManager'
import { createMockLightingConfig, createMockRGBIP, rgbLight } from '../helpers/testFixtures'
import { OutputPacing } from '../../controllers/outputPacing'

const HOST = 'lighting-node.local'

/** The error Node's dgram hands a send callback when the destination name does not resolve. */
function lookupError(code: 'ENOTFOUND' | 'EAI_AGAIN'): Error {
  return Object.assign(new Error(`getaddrinfo ${code} ${HOST}`), {
    code,
    errno: -3008,
    syscall: 'getaddrinfo',
    hostname: HOST,
  })
}

let sacn: SacnSender
let publisher: DmxPublisher
let errors: SenderError[]

/** sACN unicast to a named host behind a real publisher and governor at the default rates. */
async function sacnBehindPublisher(): Promise<void> {
  sacn = new SacnSender({ universe: 1, useUnicast: true, unicastDestination: HOST })
  await sacn.start()
  errors = []
  sacn.onSendError((error) => errors.push(error))
  publisher = new DmxPublisher(
    fakeSenderManager({ send: (_slot, buffer) => sacn.send(buffer) }),
    null,
    new StrobeStateManager(),
    { outputPacing: new OutputPacing(), faultHold: new OutputFaultHold(), outputRateHz: 44 },
  )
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

/** Publishes every 10 ms tick for `ms`, as the light transition controller does. */
async function publishFor(ms: number, red: (tick: number) => number = () => 255): Promise<void> {
  for (let tick = 0; tick < ms / 10; tick++) {
    publisher.publish(new Map([['a1', createMockRGBIP({ red: red(tick), intensity: 255 })]]))
    await jest.advanceTimersByTimeAsync(10)
  }
}

const payloads = (): Array<Record<number, number>> =>
  mockLibrarySend.mock.calls.map(([packet]) => packet.payload)

beforeEach(() => {
  jest.useFakeTimers()
  // The sender throttle reads a clock of 0 as never sent.
  jest.advanceTimersByTime(1000)
  mockLibrarySend.mockReset()
  mockLibrarySend.mockResolvedValue(undefined)
})

afterEach(async () => {
  publisher.shutdown()
  const stopping = sacn.stop()
  await jest.advanceTimersByTimeAsync(100)
  await stopping
  jest.useRealTimers()
})

describe('SacnSender behind the publisher when sends fail', () => {
  it('sends a static look again after the frame the throttle held fails to go out', async () => {
    await sacnBehindPublisher()
    mockLibrarySend
      .mockRejectedValueOnce(lookupError('EAI_AGAIN'))
      .mockRejectedValueOnce(lookupError('EAI_AGAIN'))

    await publishFor(500)

    expect(mockLibrarySend.mock.calls.length).toBeGreaterThan(2)
    expect(new Set(payloads().map((payload) => JSON.stringify(payload))).size).toBe(1)
  })

  it.each([
    ['a static look', () => 255],
    ['a look that changes every tick', (tick: number) => tick % 256],
  ])(
    'reports a destination that stops resolving once while it keeps failing, on %s',
    async (_look, red) => {
      await sacnBehindPublisher()
      mockLibrarySend.mockRejectedValue(lookupError('ENOTFOUND'))

      await publishFor(1000, red)

      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ senderId: 'sacn', code: 'ENOTFOUND', shouldDisable: false })
    },
  )

  it('turns sACN off once its destination has failed to resolve for five seconds', async () => {
    await sacnBehindPublisher()
    mockLibrarySend.mockRejectedValue(lookupError('ENOTFOUND'))

    await publishFor(4900)
    expect(errors.filter((error) => error.shouldDisable)).toHaveLength(0)

    await publishFor(2000)
    expect(errors.filter((error) => error.shouldDisable)).toHaveLength(1)
  })

  it('starts the five seconds again once the destination resolves', async () => {
    await sacnBehindPublisher()
    mockLibrarySend.mockRejectedValue(lookupError('ENOTFOUND'))
    await publishFor(4000)
    mockLibrarySend.mockResolvedValue(undefined)
    await publishFor(100)
    mockLibrarySend.mockRejectedValue(lookupError('ENOTFOUND'))

    await publishFor(4000)

    expect(errors.map((error) => error.shouldDisable)).toEqual([false, false])
  })
})
