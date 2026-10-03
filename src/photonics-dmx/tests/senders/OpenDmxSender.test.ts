/**
 * OpenDmxSender tests: construction, start/stop lifecycle, send, getUniverse, error callback.
 * Uses an injected device factory so no real hardware or npm mock is required.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { OpenDmxSender } from '../../senders/OpenDmxSender'
import { SenderError } from '../../senders/BaseSender'

const mockStart = jest.fn().mockImplementation(() => Promise.resolve())
const mockWriteChannels = jest.fn()
const mockStop = jest.fn().mockImplementation(() => Promise.resolve())

function createMockDeviceFactory(): (
  _path: string,
  _options: unknown,
) => {
  start(): Promise<void>
  writeChannels(b: Record<number, number>): void
  stop(): Promise<void>
} {
  return () => ({
    start: mockStart as () => Promise<void>,
    writeChannels: mockWriteChannels,
    stop: mockStop as () => Promise<void>,
  })
}

describe('OpenDmxSender', () => {
  let sender: OpenDmxSender

  beforeEach(() => {
    jest.clearAllMocks()
    mockStart.mockReset().mockImplementation(() => Promise.resolve())
    mockWriteChannels.mockReset()
    mockStop.mockReset().mockImplementation(() => Promise.resolve())
    sender = new OpenDmxSender(
      '/dev/ttyUSB0',
      { dmxSpeed: 40 },
      'uni1',
      0,
      createMockDeviceFactory(),
    )
  })

  afterEach(async () => {
    await sender.stop().catch(() => {})
  })

  it('constructs with port and options', () => {
    expect(sender.getUniverse()).toBe(0)
  })

  it('constructs with custom universe', () => {
    const customSender = new OpenDmxSender('/dev/ttyUSB1', { dmxSpeed: 44 }, 'uni1', 1)
    expect(customSender.getUniverse()).toBe(1)
  })

  it('start initializes device adapter', async () => {
    await sender.start()
    expect(mockStart).toHaveBeenCalled()
  })

  it('send passes buffer to device after start', async () => {
    await sender.start()
    await sender.send({ 1: 255, 2: 128 })
    expect(mockWriteChannels).toHaveBeenCalledWith({ 1: 255, 2: 128 })
  })

  it('send before start throws and does not call writeChannels', async () => {
    await sender.send({ 1: 0 }).catch(() => {})
    expect(mockWriteChannels).not.toHaveBeenCalled()
  })

  it('stop calls device stop', async () => {
    await sender.start()
    await sender.stop()
    expect(mockStop).toHaveBeenCalled()
  })

  it('stop when not started is a no-op', async () => {
    await sender.stop()
    expect(mockStop).not.toHaveBeenCalled()
  })

  it('getUniverse returns configured universe', () => {
    expect(sender.getUniverse()).toBe(0)
  })

  it('onSendError registers listener and send error is emitted', async () => {
    const listener = jest.fn()
    sender.onSendError(listener)
    await sender.start()
    mockWriteChannels.mockImplementationOnce(() => {
      throw new Error('Device write failed')
    })
    await sender.send({ 1: 0 }).catch(() => {})
    expect(listener).toHaveBeenCalledWith(expect.any(SenderError))
    expect((listener.mock.calls[0][0] as SenderError).senderId).toBe('opendmx')
  })

  it('reports a device error as one that disables the sender', async () => {
    let onError: ((err: Error) => void) | undefined
    const reporting = new OpenDmxSender('/dev/ttyUSB0', { dmxSpeed: 40 }, 'uni1', 0, (_p, opts) => {
      onError = opts.onError
      return { start: async () => {}, writeChannels: () => {}, stop: async () => {} }
    })
    const listener = jest.fn()
    reporting.onSendError(listener)
    await reporting.start()

    onError?.(Object.assign(new Error('Device gone'), { code: 'EIO' }))

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ senderId: 'opendmx', shouldDisable: true }),
    )
    await reporting.stop()
  })

  it('a single transient write failure reports a non-disabling error', async () => {
    const listener = jest.fn()
    sender.onSendError(listener)
    await sender.start()
    mockWriteChannels.mockImplementationOnce(() => {
      throw new Error('Device write failed')
    })
    await sender.send({ 1: 0 })
    await sender.send({ 1: 1 }) // recovers

    expect(listener).toHaveBeenCalledTimes(1)
    expect((listener.mock.calls[0][0] as SenderError).shouldDisable).toBe(false)
  })

  it('three consecutive write failures escalate to a disabling error', async () => {
    const listener = jest.fn()
    sender.onSendError(listener)
    await sender.start()
    mockWriteChannels.mockImplementation(() => {
      throw new Error('Device write failed')
    })
    await sender.send({ 1: 0 })
    await sender.send({ 1: 0 })
    await sender.send({ 1: 0 })

    const flags = listener.mock.calls.map((c) => (c[0] as SenderError).shouldDisable)
    expect(flags).toEqual([false, false, true])
  })

  it('a successful write resets the failure streak', async () => {
    const listener = jest.fn()
    sender.onSendError(listener)
    await sender.start()
    mockWriteChannels
      .mockImplementationOnce(() => {
        throw new Error('Device write failed')
      })
      .mockImplementationOnce(() => {
        throw new Error('Device write failed')
      })
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error('Device write failed')
      })
    await sender.send({ 1: 0 })
    await sender.send({ 1: 0 })
    await sender.send({ 1: 0 }) // success clears the streak
    await sender.send({ 1: 0 })

    const flags = listener.mock.calls.map((c) => (c[0] as SenderError).shouldDisable)
    expect(flags).toEqual([false, false, false])
  })

  it('passes a usleep function to the device adapter for precise DMX framing', async () => {
    let capturedUsleep: unknown
    const capturingFactory = (
      _path: string,
      options: { usleep?: unknown },
    ): {
      start(): Promise<void>
      writeChannels(b: Record<number, number>): void
      stop(): Promise<void>
    } => {
      capturedUsleep = options.usleep
      return {
        start: mockStart as () => Promise<void>,
        writeChannels: mockWriteChannels,
        stop: mockStop as () => Promise<void>,
      }
    }
    const s = new OpenDmxSender('/dev/ttyUSB0', { dmxSpeed: 40 }, 'uni1', 0, capturingFactory)
    await s.start()
    expect(typeof capturedUsleep).toBe('function')
    await s.stop().catch(() => {})
  })
})

describe('OpenDmxSender stop() and port close', () => {
  it('stop() triggers adapter stop which closes fake serial port and resolves', async () => {
    const portCloseMock = jest.fn<(cb: (err?: Error | null) => void) => void>((cb) => cb())
    const adapterStopMock = jest.fn().mockImplementation(async () => {
      await new Promise<void>((res) => portCloseMock(() => res()))
    })
    const factory = () => ({
      start: jest.fn() as () => Promise<void>,
      writeChannels: jest.fn(),
      stop: adapterStopMock as () => Promise<void>,
    })
    const s = new OpenDmxSender('/dev/ttyUSB0', { dmxSpeed: 40 }, 'uni1', 0, factory)
    await s.start()
    portCloseMock.mockClear()
    await s.stop()
    expect(adapterStopMock).toHaveBeenCalled()
    expect(portCloseMock).toHaveBeenCalled()
  })

  it('repeated stop() is safe (idempotent)', async () => {
    const mockStopIdempotent = jest.fn() as () => Promise<void>
    const factory = () => ({
      start: jest.fn() as () => Promise<void>,
      writeChannels: jest.fn(),
      stop: mockStopIdempotent,
    })
    const s = new OpenDmxSender('/dev/ttyUSB0', { dmxSpeed: 40 }, 'uni1', 0, factory)
    await s.start()
    await s.stop()
    await s.stop()
    await s.stop()
    expect(mockStopIdempotent).toHaveBeenCalledTimes(1)
  })
})
