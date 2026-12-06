import * as dgram from 'dgram'
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { Rb3eNetworkListener } from '../../listeners/RB3/Rb3eNetworkListener'

// Real node:dgram sockets, each bound to an ephemeral loopback port in place of the RB3E port.
const mockSockets: dgram.Socket[] = []
jest.mock('dgram', () => {
  const real = jest.requireActual<typeof import('dgram')>('dgram')
  return {
    createSocket: jest.fn(() => {
      const socket = real.createSocket('udp4')
      const bind = socket.bind.bind(socket)
      Object.assign(socket, { bind: () => bind(0, '127.0.0.1') })
      mockSockets.push(socket)
      return socket
    }),
  }
})

const listeners: Rb3eNetworkListener[] = []

afterEach(async () => {
  for (const listener of listeners.splice(0)) await listener.stop()
})

describe('Rb3eNetworkListener on a loopback socket', () => {
  it('closes the socket once when a subscriber stops the listener on a runtime error', async () => {
    const listener = new Rb3eNetworkListener()
    listeners.push(listener)
    const stopped: Promise<void>[] = []
    listener.on('rb3-error', () => stopped.push(listener.stop()))
    await listener.start()
    const socket = mockSockets[mockSockets.length - 1]

    expect(() => socket.emit('error', new Error('recvmsg EHOSTUNREACH'))).not.toThrow()
    await Promise.all(stopped)

    expect(stopped).toHaveLength(1)
    expect(() => socket.close()).toThrow(
      expect.objectContaining({ code: 'ERR_SOCKET_DGRAM_NOT_RUNNING' }),
    )
  })
})
