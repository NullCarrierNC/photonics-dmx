// Replace the real UDP socket with one that throws on a second close, as node:dgram's does.
jest.mock('dgram', () => ({
  createSocket: jest.fn(),
}))

import * as dgram from 'dgram'
import { ChainFanout } from '../../controllers/ChainFanout'
import { YargNetworkListener } from '../../listeners/YARG/YargNetworkListener'
import { FakeUdpSocket } from '../helpers/fakeUdpSocket'

const mockedCreateSocket = dgram.createSocket as jest.Mock

/** A socket whose bind answers at once, or leaves its callback for the test when `held`. */
function socket(held?: { bound: () => void }): FakeUdpSocket {
  const sock = new FakeUdpSocket()
  sock.bind.mockImplementation((_port, callback) => {
    if (held) held.bound = () => callback?.()
    else callback?.()
  })
  mockedCreateSocket.mockReturnValueOnce(sock)
  return sock
}

describe('YargNetworkListener socket close', () => {
  let listener: YargNetworkListener

  beforeEach(() => {
    jest.clearAllMocks()
    listener = new YargNetworkListener(new ChainFanout().cueRuntime('yarg'))
  })

  afterEach(async () => {
    await listener.shutdown()
  })

  it('closes the socket once across repeated stops', async () => {
    const sock = socket()
    await listener.start()

    await listener.stop()
    await listener.stop()
    await listener.shutdown()

    expect(sock.close).toHaveBeenCalledTimes(1)
  })

  it('closes the socket once when a subscriber stops the listener on a runtime error', async () => {
    const sock = socket()
    const stopped: Promise<void>[] = []
    listener.on('yarg-error', () => stopped.push(listener.stop()))
    await listener.start()

    expect(() => sock.emit('error', new Error('recvmsg EHOSTUNREACH'))).not.toThrow()
    await Promise.all(stopped)
    await listener.stop()

    expect(sock.close).toHaveBeenCalledTimes(1)
  })

  it('closes the socket once on a runtime error with no subscriber', async () => {
    const sock = socket()
    await listener.start()

    sock.emit('error', new Error('recvmsg EHOSTUNREACH'))
    await listener.stop()

    expect(sock.close).toHaveBeenCalledTimes(1)
  })

  it('closes the socket on a runtime error whose subscriber throws', async () => {
    const sock = socket()
    listener.on('yarg-error', () => {
      throw new Error('subscriber failed')
    })
    await listener.start()

    expect(() => sock.emit('error', new Error('recvmsg EHOSTUNREACH'))).toThrow('subscriber failed')

    expect(sock.close).toHaveBeenCalledTimes(1)
  })

  it('leaves a restarted session running when its old socket reports an error', async () => {
    const first = socket()
    await listener.start()
    await listener.stop()
    const second = socket()
    await listener.start()
    const errors: unknown[] = []
    listener.on('yarg-error', (error) => errors.push(error))

    first.emit('error', new Error('late from the closed socket'))
    await new Promise((resolve) => setImmediate(resolve))

    expect(errors).toEqual([])
    expect(second.close).not.toHaveBeenCalled()
  })

  it('closes the socket once when its bind fails', async () => {
    const sock = new FakeUdpSocket()
    sock.bind.mockImplementation(() => sock.emit('error', new Error('bind EADDRINUSE')))
    mockedCreateSocket.mockReturnValueOnce(sock)

    await expect(listener.start()).rejects.toThrow('bind EADDRINUSE')
    await listener.stop()

    expect(sock.close).toHaveBeenCalledTimes(1)
  })

  it('closes the socket once when a stop overtakes its bind', async () => {
    const held = { bound: () => {} }
    const sock = socket(held)
    const started = listener.start()

    await listener.stop()
    await expect(started).rejects.toThrow('stopped before it started listening')
    held.bound()
    await listener.stop()

    expect(sock.close).toHaveBeenCalledTimes(1)
  })
})
