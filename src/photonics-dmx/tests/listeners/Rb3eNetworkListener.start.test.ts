// Replace the real UDP socket so bind outcomes can be scripted without touching the network.
jest.mock('dgram', () => ({
  createSocket: jest.fn(),
}))

import * as dgram from 'dgram'
import { Rb3eNetworkListener } from '../../listeners/RB3/Rb3eNetworkListener'
import { FakeUdpSocket as FakeSocket } from '../helpers/fakeUdpSocket'

const mockedCreateSocket = dgram.createSocket as jest.Mock

/** How a start promise stands once pending callbacks have run. */
function outcome(started: Promise<void>): Promise<string> {
  return Promise.race([
    started.then(
      () => 'resolved',
      (err: Error) => `rejected: ${err.message}`,
    ),
    new Promise<string>((resolve) => setImmediate(() => resolve('pending'))),
  ])
}

describe('Rb3eNetworkListener.start', () => {
  beforeEach(() => jest.clearAllMocks())

  it('resolves once the socket is listening', async () => {
    const sock = new FakeSocket()
    mockedCreateSocket.mockReturnValue(sock)
    sock.bind.mockImplementation(() => sock.emit('listening'))

    const listener = new Rb3eNetworkListener()
    await expect(listener.start()).resolves.toBeUndefined()
  })

  it('rejects on a bind failure (port in use) instead of reporting success', async () => {
    const sock = new FakeSocket()
    mockedCreateSocket.mockReturnValue(sock)
    const inUse = Object.assign(new Error('bind EADDRINUSE'), { code: 'EADDRINUSE' })
    sock.bind.mockImplementation(() => sock.emit('error', inUse))

    const listener = new Rb3eNetworkListener()
    await expect(listener.start()).rejects.toMatchObject({ code: 'EADDRINUSE' })
  })

  it('can retry start after a failed bind', async () => {
    const bad = new FakeSocket()
    bad.bind.mockImplementation(() => bad.emit('error', new Error('bind failed')))
    const good = new FakeSocket()
    good.bind.mockImplementation(() => good.emit('listening'))
    mockedCreateSocket.mockReturnValueOnce(bad).mockReturnValueOnce(good)

    const listener = new Rb3eNetworkListener()
    await expect(listener.start()).rejects.toThrow('bind failed')
    await expect(listener.start()).resolves.toBeUndefined()
  })

  it('a runtime socket error after a successful bind does not reject the settled start', async () => {
    const sock = new FakeSocket()
    mockedCreateSocket.mockReturnValue(sock)
    sock.bind.mockImplementation(() => sock.emit('listening'))

    const listener = new Rb3eNetworkListener()
    await listener.start()
    // Routed through the runtime handler; the promise is already settled, so no rejection surfaces.
    expect(() => sock.emit('error', new Error('runtime failure'))).not.toThrow()
  })

  it('does not emit rb3-error on a bind failure', async () => {
    const sock = new FakeSocket()
    mockedCreateSocket.mockReturnValue(sock)
    sock.bind.mockImplementation(() => sock.emit('error', new Error('bind failed')))

    const listener = new Rb3eNetworkListener()
    const errors: unknown[] = []
    listener.on('rb3-error', (payload) => errors.push(payload))

    await expect(listener.start()).rejects.toThrow('bind failed')
    expect(errors).toEqual([])
  })

  it('can emit a runtime error again after stop and a successful restart', async () => {
    const first = new FakeSocket()
    first.bind.mockImplementation(() => first.emit('listening'))
    const second = new FakeSocket()
    second.bind.mockImplementation(() => second.emit('listening'))
    mockedCreateSocket.mockReturnValueOnce(first).mockReturnValueOnce(second)

    const listener = new Rb3eNetworkListener()
    const errors: unknown[] = []
    listener.on('rb3-error', (payload) => errors.push(payload))

    await listener.start()
    first.emit('error', new Error('first runtime failure'))
    await listener.stop()

    await listener.start()
    second.emit('error', new Error('second runtime failure'))

    expect(errors).toEqual([
      { type: 'runtime-error', message: 'first runtime failure' },
      { type: 'runtime-error', message: 'second runtime failure' },
    ])
  })

  it('emits a runtime-error event exactly once after a post-bind socket failure', async () => {
    const sock = new FakeSocket()
    mockedCreateSocket.mockReturnValue(sock)
    sock.bind.mockImplementation(() => sock.emit('listening'))

    const listener = new Rb3eNetworkListener()
    const errors: unknown[] = []
    listener.on('rb3-error', (payload) => errors.push(payload))

    await listener.start()
    sock.emit('error', new Error('runtime failure'))
    sock.emit('error', new Error('second failure'))

    expect(errors).toEqual([{ type: 'runtime-error', message: 'runtime failure' }])
  })

  it('closes the socket once when a subscriber stops the listener on a runtime error', async () => {
    const sock = new FakeSocket()
    mockedCreateSocket.mockReturnValue(sock)
    sock.bind.mockImplementation(() => sock.emit('listening'))

    const listener = new Rb3eNetworkListener()
    const stopped: Promise<void>[] = []
    listener.on('rb3-error', () => stopped.push(listener.stop()))
    await listener.start()

    expect(() => sock.emit('error', new Error('recvmsg EHOSTUNREACH'))).not.toThrow()
    await Promise.all(stopped)
    expect(sock.close).toHaveBeenCalledTimes(1)
  })

  it('closes the socket once on a runtime error with no subscriber', async () => {
    const sock = new FakeSocket()
    mockedCreateSocket.mockReturnValue(sock)
    sock.bind.mockImplementation(() => sock.emit('listening'))

    const listener = new Rb3eNetworkListener()
    await listener.start()
    sock.emit('error', new Error('recvmsg EHOSTUNREACH'))
    await listener.stop()

    expect(sock.close).toHaveBeenCalledTimes(1)
  })

  it('rejects a start that a stop overtakes during its bind', async () => {
    const sock = new FakeSocket()
    mockedCreateSocket.mockReturnValue(sock)

    const listener = new Rb3eNetworkListener()
    const started = listener.start()
    await listener.stop()

    expect(await outcome(started)).toBe(
      'rejected: RB3ENetworkListener stopped before it started listening',
    )
  })

  it('starts again after a stop overtook the bind', async () => {
    const pending = new FakeSocket()
    const good = new FakeSocket()
    good.bind.mockImplementation(() => good.emit('listening'))
    mockedCreateSocket.mockReturnValueOnce(pending).mockReturnValueOnce(good)

    const listener = new Rb3eNetworkListener()
    const first = listener.start()
    await listener.stop()
    await outcome(first)

    await expect(listener.start()).resolves.toBeUndefined()
  })

  it('rejects a second start while the first bind is pending and keeps one socket', async () => {
    const sock = new FakeSocket()
    mockedCreateSocket.mockReturnValue(sock)

    const listener = new Rb3eNetworkListener()
    const first = listener.start()
    const second = listener.start()

    expect(await outcome(second)).toBe('rejected: RB3ENetworkListener start already in progress')
    expect(mockedCreateSocket).toHaveBeenCalledTimes(1)
    sock.emit('listening')
    expect(await outcome(first)).toBe('resolved')
    expect(sock.address).toHaveBeenCalled()
  })
})
