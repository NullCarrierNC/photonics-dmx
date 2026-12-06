import { SENDER_START_TIMEOUT_MS, SenderManager } from '../../controllers/SenderManager'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import type { BaseSender } from '../../senders/BaseSender'
import { EnttecProSender } from '../../senders/EnttecProSender'
import type { DmxRig, RGBIO } from '../../types'
import { createMockLightingConfig, rgbLight } from '../helpers/testFixtures'
import { OutputPacing } from '../../controllers/outputPacing'

jest.mock('../../senders/EnttecProSender', () => ({ EnttecProSender: jest.fn() }))

/** Every payload each sACN socket was asked to send, one list per socket the library opened. */
const mockSacnSockets: Array<Array<Record<number, number>>> = []

jest.mock('sacn', () => ({
  Sender: jest.fn(() => {
    const payloads: Array<Record<number, number>> = []
    mockSacnSockets.push(payloads)
    return {
      send: async (packet: { payload: Record<number, number> }) => {
        payloads.push({ ...packet.payload })
      },
      close: () => {},
    }
  }),
}))

/**
 * Stands in for the Enttec Pro driver with a start() the test settles by hand, recording the rate
 * each sender was built with.
 */
function controllableEnttec(): {
  speeds: number[]
  built: Array<{ stop: jest.Mock }>
  settleStart: (index: number, outcome?: Error) => void
  startsBegun: () => number
} {
  const speeds: number[] = []
  const built: Array<{ stop: jest.Mock }> = []
  const settles: Array<(outcome?: Error) => void> = []
  jest.mocked(EnttecProSender).mockImplementation(((
    _port: string,
    options: { dmxSpeed: number },
  ) => {
    speeds.push(options.dmxSpeed)
    const sender = {
      start: jest.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            settles.push((outcome) => (outcome ? reject(outcome) : resolve()))
          }),
      ),
      stop: jest.fn(async () => {}),
      send: jest.fn(),
      removeSendError: jest.fn(),
      onSendError: jest.fn(),
      onSendDelivered: jest.fn(),
      removeSendDelivered: jest.fn(),
      getConfiguredPort: jest.fn(() => null),
      getUniverse: jest.fn(() => 0),
      getOutputRateHz: jest.fn(() => options.dmxSpeed),
    }
    built.push(sender)
    return sender
  }) as never)
  return {
    speeds,
    built,
    settleStart: (index, outcome) => settles[index](outcome),
    startsBegun: () => settles.length,
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function makeManager(): SenderManager {
  return new SenderManager(
    {
      broadcaster: { emit: () => {} },
      hasReceivers: () => false,
    },
    new OutputPacing(),
  )
}

function injectSender(mgr: SenderManager, id: string, sender: BaseSender): void {
  ;(mgr as unknown as { enabledSenders: Map<string, BaseSender> }).enabledSenders.set(id, sender)
}

describe('SenderManager.disableAllSenders ordering', () => {
  it('detaches every sender before any stop() runs, so no frame routes during the bulk disable', async () => {
    const mgr = makeManager()
    const routedDuringStop: string[] = []

    const makeFake = (id: string): BaseSender => {
      const fake = {
        start: jest.fn(),
        stop: jest.fn(async () => {
          // From the moment the bulk disable starts, a concurrently published frame must be
          // dropped for EVERY sender — including ones whose stop() has not begun yet.
          await mgr.send('artnet', { 1: 255 })
          await mgr.send('sacn', { 1: 255 })
          for (const [otherId, other] of Object.entries(fakes)) {
            if ((other.send as jest.Mock).mock.calls.length > 0) routedDuringStop.push(otherId)
          }
        }),
        send: jest.fn(),
        removeSendError: jest.fn(),
        onSendError: jest.fn(),
        onSendDelivered: jest.fn(),
        removeSendDelivered: jest.fn(),
        getUniverse: jest.fn(() => 1),
      } as unknown as BaseSender
      injectSender(mgr, id, fake)
      return fake
    }
    const fakes: Record<string, BaseSender> = {
      artnet: makeFake('artnet'),
      sacn: makeFake('sacn'),
    }

    await mgr.disableAllSenders()

    expect(routedDuringStop).toEqual([])
    expect(fakes.artnet.stop).toHaveBeenCalledTimes(1)
    expect(fakes.sacn.stop).toHaveBeenCalledTimes(1)
    expect(fakes.artnet.removeSendError).toHaveBeenCalledTimes(1)
    expect(mgr.isSenderEnabled('artnet')).toBe(false)
    expect(mgr.isSenderEnabled('sacn')).toBe(false)
  })

  it('a rejecting stop() does not abort the others', async () => {
    const mgr = makeManager()
    const bad = {
      start: jest.fn(),
      stop: jest.fn(async () => {
        throw new Error('stop failed')
      }),
      send: jest.fn(),
      removeSendError: jest.fn(),
      onSendError: jest.fn(),
      onSendDelivered: jest.fn(),
      removeSendDelivered: jest.fn(),
      getUniverse: jest.fn(() => 1),
    } as unknown as BaseSender
    const good = {
      start: jest.fn(),
      stop: jest.fn(async () => {}),
      send: jest.fn(),
      removeSendError: jest.fn(),
      onSendError: jest.fn(),
      onSendDelivered: jest.fn(),
      removeSendDelivered: jest.fn(),
      getUniverse: jest.fn(() => 1),
    } as unknown as BaseSender
    injectSender(mgr, 'artnet', bad)
    injectSender(mgr, 'sacn', good)

    await expect(mgr.disableAllSenders()).resolves.toBeUndefined()
    expect(good.stop).toHaveBeenCalledTimes(1)
    expect(mgr.isSenderEnabled('artnet')).toBe(false)
    expect(mgr.isSenderEnabled('sacn')).toBe(false)
  })
})

describe('SenderManager.disableSender ordering', () => {
  it('detaches the sender before stop() runs, so the publisher cannot route a frame over the blackout', async () => {
    const mgr = makeManager()
    let enabledDuringStop: boolean | null = null
    let routedDuringStop = false

    const sender = {
      start: jest.fn(),
      stop: jest.fn(async () => {
        // stop() blacks out then waits before closing; during this window the publisher must no
        // longer be able to reach this sender.
        enabledDuringStop = mgr.isSenderEnabled('artnet')
        await mgr.send('artnet', { 1: 255 }) // a live frame published mid-stop must be dropped
        if ((sender.send as jest.Mock).mock.calls.length > 0) routedDuringStop = true
      }),
      send: jest.fn(),
      removeSendError: jest.fn(),
      onSendError: jest.fn(),
      onSendDelivered: jest.fn(),
      removeSendDelivered: jest.fn(),
      getUniverse: jest.fn(() => 1),
    } as unknown as BaseSender
    injectSender(mgr, 'artnet', sender)

    expect(mgr.isSenderEnabled('artnet')).toBe(true)
    await mgr.disableSender('artnet')

    expect(enabledDuringStop).toBe(false)
    expect(routedDuringStop).toBe(false)
    expect(sender.stop).toHaveBeenCalledTimes(1)
    expect(mgr.isSenderEnabled('artnet')).toBe(false)
  })
})

describe('SenderManager.restartSender on a sender still starting', () => {
  const config = (dmxSpeed: number) => ({
    sender: 'enttecpro' as const,
    devicePath: 'COM3',
    dmxSpeed,
  })

  it('waits for the start to finish, then restarts with the new config', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()

    const enabling = mgr.enableSender('enttecpro', 'enttecpro', config(40))
    const restarting = mgr.restartSender('enttecpro', config(20))
    await flush()
    expect(enttec.speeds).toEqual([40])

    enttec.settleStart(0)
    await enabling
    for (let i = 0; i < 10 && enttec.startsBegun() < 2; i += 1) {
      await flush()
    }
    enttec.settleStart(1)
    await restarting

    expect(enttec.speeds).toEqual([40, 20])
    expect(mgr.getEnabledSenders()).toEqual(['enttecpro'])
  })

  it('leaves a sender whose start failed off', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()

    const enabling = mgr.enableSender('enttecpro', 'enttecpro', config(40))
    const restarting = mgr.restartSender('enttecpro', config(20))
    await flush()

    enttec.settleStart(0, new Error('no device'))
    await expect(enabling).rejects.toThrow('no device')
    await restarting

    expect(enttec.speeds).toEqual([40])
    expect(mgr.isSenderEnabled('enttecpro')).toBe(false)
  })
})

describe('SenderManager started-sender callback', () => {
  const config = { sender: 'enttecpro' as const, devicePath: 'COM3', dmxSpeed: 40 }

  it('runs with the id of a wire sender once it has started', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()
    const started = jest.fn(() => {
      expect(mgr.getEnabledWireSenders()).toEqual(['enttecpro'])
    })
    mgr.setOnWireSenderStarted(started)

    const enabling = mgr.enableSender('enttecpro', 'enttecpro', config)
    await flush()
    expect(started).not.toHaveBeenCalled()
    enttec.settleStart(0)
    await enabling

    expect(started).toHaveBeenCalledWith('enttecpro')
  })

  it('leaves a sender enabled when the callback throws', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()
    mgr.setOnWireSenderStarted(() => {
      throw new Error('publisher gone')
    })

    const enabling = mgr.enableSender('enttecpro', 'enttecpro', config)
    await flush()
    enttec.settleStart(0)

    await expect(enabling).resolves.toBeUndefined()
    expect(mgr.isSenderEnabled('enttecpro')).toBe(true)
  })
})

describe('SenderManager restarting sACN under a held look', () => {
  const config = { sender: 'sacn' as const, universe: 1 }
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
  const red: RGBIO = {
    red: 255,
    green: 0,
    blue: 0,
    intensity: 255,
    opacity: 1,
    blendMode: 'replace',
  }
  let mgr: SenderManager
  let publisher: DmxPublisher

  beforeEach(() => {
    mockSacnSockets.length = 0
    mgr = makeManager()
    publisher = new DmxPublisher(mgr, null, new StrobeStateManager(), {
      outputPacing: new OutputPacing(),
      faultHold: new OutputFaultHold(),
      outputRateHz: 44,
    })
    publisher.updateActiveRigs([rig])
    mgr.setOnWireSenderStarted((wireId) => publisher.onWireSenderStarted(wireId))
  })

  afterEach(async () => {
    publisher.shutdown()
    await mgr.shutdown()
  })

  it('puts the look on the socket that replaces the restarted one', async () => {
    await mgr.enableSender('sacn', 'sacn', config)
    publisher.publish(new Map([['front-1', red]]))

    await mgr.restartSender('sacn', config)
    await flush()

    expect(mockSacnSockets).toHaveLength(2)
    expect(mockSacnSockets[1]).toContainEqual(expect.objectContaining({ 1: 255, 2: 255 }))
  })
})

describe('SenderManager toggled while a sender starts', () => {
  const config = { sender: 'enttecpro' as const, devicePath: 'COM3', dmxSpeed: 40 }

  it('stops a sender switched off during its start once the start completes', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()

    const enabling = mgr.enableSender('enttecpro', 'enttecpro', config)
    await flush()
    const disabling = mgr.disableSender('enttecpro')
    await flush()
    expect(mgr.isSenderEnabled('enttecpro')).toBe(true)

    enttec.settleStart(0)
    await Promise.all([enabling, disabling])

    expect(mgr.isSenderEnabled('enttecpro')).toBe(false)
    expect(enttec.built[0].stop).toHaveBeenCalledTimes(1)
  })

  it('runs one sender after on, off and on again during a start', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()

    const toggles = [
      mgr.enableSender('enttecpro', 'enttecpro', config),
      mgr.disableSender('enttecpro'),
      mgr.enableSender('enttecpro', 'enttecpro', config),
    ]
    await flush()
    enttec.settleStart(0)
    for (let i = 0; i < 10 && enttec.startsBegun() < 2; i += 1) {
      await flush()
    }
    enttec.settleStart(1)
    await Promise.all(toggles)

    expect(mgr.getEnabledSenders()).toEqual(['enttecpro'])
    expect(enttec.built).toHaveLength(2)
    expect(enttec.built[0].stop).toHaveBeenCalledTimes(1)
    expect(enttec.built[1].stop).not.toHaveBeenCalled()
  })
})

describe('SenderManager start that hits a network error', () => {
  const config = { sender: 'enttecpro' as const, devicePath: 'COM3', dmxSpeed: 40 }

  it('starts a retry only once the failed start has been stopped', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()
    const first = mgr.enableSender('enttecpro', 'enttecpro', config)
    const failed = expect(first).rejects.toThrow('network error during initialization')
    await flush()
    let finishStop: () => void = () => {}
    enttec.built[0].stop.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve
        }),
    )
    mgr.markInitFailed('enttecpro')
    enttec.settleStart(0)
    await failed

    const retry = mgr.enableSender('enttecpro', 'enttecpro', config)
    for (let i = 0; i < 10; i += 1) await flush()
    expect(enttec.startsBegun()).toBe(1)

    finishStop()
    for (let i = 0; i < 10 && enttec.startsBegun() < 2; i += 1) {
      await flush()
    }
    expect(enttec.startsBegun()).toBe(2)
    enttec.settleStart(1)
    await retry
    expect(mgr.getEnabledSenders()).toEqual(['enttecpro'])
  })
})

describe('SenderManager start that never settles', () => {
  const config = { sender: 'enttecpro' as const, devicePath: 'COM3', dmxSpeed: 40 }

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('fails the enable and stops the sender once its start runs out of time', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()

    const enabling = mgr.enableSender('enttecpro', 'enttecpro', config)
    const failed = expect(enabling).rejects.toThrow('did not start within')
    await flush()
    jest.advanceTimersByTime(SENDER_START_TIMEOUT_MS)
    await failed

    expect(mgr.isSenderEnabled('enttecpro')).toBe(false)
    expect(enttec.built[0].stop).toHaveBeenCalledTimes(1)
  })

  it('stops the sender again when its start settles after running out of time', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()

    const enabling = mgr.enableSender('enttecpro', 'enttecpro', config)
    const failed = expect(enabling).rejects.toThrow('did not start within')
    await flush()
    jest.advanceTimersByTime(SENDER_START_TIMEOUT_MS)
    await failed
    enttec.settleStart(0)
    await flush()

    expect(mgr.isSenderEnabled('enttecpro')).toBe(false)
    expect(enttec.built[0].stop).toHaveBeenCalledTimes(2)
  })

  it('runs the change queued behind it once the late start has been stopped', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()

    const first = mgr.enableSender('enttecpro', 'enttecpro', config)
    const failed = expect(first).rejects.toThrow('did not start within')
    const second = mgr.enableSender('enttecpro', 'enttecpro', config)
    await flush()
    jest.advanceTimersByTime(SENDER_START_TIMEOUT_MS)
    await failed
    enttec.settleStart(0)
    for (let i = 0; i < 10 && enttec.startsBegun() < 2; i += 1) {
      await flush()
    }
    enttec.settleStart(1)
    await second

    expect(mgr.getEnabledSenders()).toEqual(['enttecpro'])
  })

  it('starts a retry only once the late start has settled and its stop has finished', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()
    const first = mgr.enableSender('enttecpro', 'enttecpro', config)
    const failed = expect(first).rejects.toThrow('did not start within')
    await flush()
    jest.advanceTimersByTime(SENDER_START_TIMEOUT_MS)
    await failed
    let finishStop: () => void = () => {}
    enttec.built[0].stop.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve
        }),
    )

    const retry = mgr.enableSender('enttecpro', 'enttecpro', config)
    await flush()
    enttec.settleStart(0)
    await flush()
    expect(enttec.startsBegun()).toBe(1)

    finishStop()
    for (let i = 0; i < 10 && enttec.startsBegun() < 2; i += 1) {
      await flush()
    }
    expect(enttec.startsBegun()).toBe(2)
    enttec.settleStart(1)
    await retry
    expect(mgr.getEnabledSenders()).toEqual(['enttecpro'])
  })

  it('refuses a retry while the late start stays open past the start bound', async () => {
    const enttec = controllableEnttec()
    const mgr = makeManager()
    const first = mgr.enableSender('enttecpro', 'enttecpro', config)
    const failed = expect(first).rejects.toThrow('did not start within')
    await flush()
    jest.advanceTimersByTime(SENDER_START_TIMEOUT_MS)
    await failed

    const retry = mgr.enableSender('enttecpro', 'enttecpro', config)
    const refused = expect(retry).rejects.toThrow('still letting go')
    await flush()
    jest.advanceTimersByTime(SENDER_START_TIMEOUT_MS)
    await refused

    expect(enttec.startsBegun()).toBe(1)
    expect(mgr.isSenderEnabled('enttecpro')).toBe(false)
  })
})
