import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { SenderLifecycleController } from '../../controllers/SenderLifecycleController'
import { SENDER_START_TIMEOUT_MS } from '../../../photonics-dmx/controllers/SenderManager'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import type { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

/** The serial device: a universe holds the port from the open until a close after it registered. */
const mockDevice = { opensBegun: 0, open: 0, mostOpen: 0, finishOpen: [] as Array<() => void> }

jest.mock('dmx-ts', () => ({
  DMX: jest.fn().mockImplementation(() => {
    let registered = false
    return {
      addUniverse: jest.fn(
        () =>
          new Promise((resolve) => {
            mockDevice.opensBegun += 1
            mockDevice.open += 1
            mockDevice.mostOpen = Math.max(mockDevice.mostOpen, mockDevice.open)
            mockDevice.finishOpen.push(() => {
              registered = true
              resolve({ update: jest.fn() })
            })
          }),
      ),
      removeAllListeners: jest.fn(),
      close: jest.fn(async () => {
        if (!registered) return
        registered = false
        mockDevice.open -= 1
      }),
    }
  }),
  EnttecUSBDMXProDriver: jest.fn().mockImplementation(() => ({})),
}))

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await new Promise<void>((resolve) => setImmediate(resolve))
}

const CONFIG = { sender: 'enttecpro' as const, devicePath: 'COM3', dmxSpeed: 40 }

describe('a sender start that ran out of time, then a controller restart', () => {
  let senders: SenderLifecycleController

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] })
    Object.assign(mockDevice, { opensBegun: 0, open: 0, mostOpen: 0, finishOpen: [] })
    senders = new SenderLifecycleController(
      () => ({}) as ConfigurationManager,
      {
        broadcaster: noopRuntimeBroadcaster(),
        hasReceivers: () => false,
      },
      new OutputPacing(),
    )
  })

  afterEach(async () => {
    const shutdown = senders.shutdownSenderOnAppExit()
    await flush()
    jest.advanceTimersByTime(1000)
    await shutdown
    jest.useRealTimers()
  })

  it('opens the device for the retry only once the late start has let go', async () => {
    const timedOut = expect(
      senders.getSenderManager().enableSender('enttecpro', 'enttecpro', CONFIG),
    ).rejects.toThrow('did not start within')
    await flush()
    jest.advanceTimersByTime(SENDER_START_TIMEOUT_MS)
    await timedOut

    await senders.resetSenderForControllerRestart()
    const retry = senders.getSenderManager().enableSender('enttecpro', 'enttecpro', CONFIG)
    await flush()
    expect(mockDevice.opensBegun).toBe(1)

    mockDevice.finishOpen[0]()
    await flush()
    jest.advanceTimersByTime(1000)
    await flush()
    expect(mockDevice.opensBegun).toBe(2)
    mockDevice.finishOpen[1]()
    await retry

    expect(mockDevice.open).toBe(1)
    expect(mockDevice.mostOpen).toBe(1)
  })
})
