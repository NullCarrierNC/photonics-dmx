import * as dgram from 'dgram'
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { ChainFanout } from '../../controllers/ChainFanout'
import { Rb3eNetworkListener } from '../../listeners/RB3/Rb3eNetworkListener'
import { YargNetworkListener } from '../../listeners/YARG/YargNetworkListener'

// Real node:dgram sockets. Each listener socket binds to whichever loopback port the test occupies.
const listenerSockets: dgram.Socket[] = []
let occupiedPort = 0
jest.mock('dgram', () => {
  const real = jest.requireActual<typeof import('dgram')>('dgram')
  const createSocket = jest.fn((...args: Parameters<typeof real.createSocket>) => {
    const socket = real.createSocket(...args)
    const bind = socket.bind.bind(socket)
    Object.assign(socket, {
      bind: (_port: number, callback?: () => void) => bind(occupiedPort, '127.0.0.1', callback),
    })
    listenerSockets.push(socket)
    return socket
  })
  return { ...real, createSocket }
})

const realDgram = jest.requireActual<typeof import('dgram')>('dgram')
const blockers: dgram.Socket[] = []

/** Holds an ephemeral loopback port so the next listener bind fails with EADDRINUSE. */
function occupyPort(): Promise<void> {
  return new Promise((resolve, reject) => {
    const blocker = realDgram.createSocket('udp4')
    blockers.push(blocker)
    blocker.once('error', reject)
    blocker.bind(0, '127.0.0.1', () => {
      occupiedPort = blocker.address().port
      resolve()
    })
  })
}

/** Closing a socket that is already closed throws ERR_SOCKET_DGRAM_NOT_RUNNING. */
function closeCode(socket: dgram.Socket): string | undefined {
  try {
    socket.close()
    return undefined
  } catch (err) {
    return typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : 'unknown'
  }
}

afterEach(() => {
  for (const socket of [...listenerSockets.splice(0), ...blockers.splice(0)]) closeCode(socket)
})

describe('a listener whose bind fails', () => {
  it('RB3 closes the failed socket', async () => {
    await occupyPort()
    const listener = new Rb3eNetworkListener()

    await expect(listener.start()).rejects.toMatchObject({ code: 'EADDRINUSE' })

    expect(closeCode(listenerSockets[listenerSockets.length - 1])).toBe(
      'ERR_SOCKET_DGRAM_NOT_RUNNING',
    )
  })

  it('YARG closes the failed socket', async () => {
    await occupyPort()
    const listener = new YargNetworkListener(new ChainFanout().cueRuntime('yarg'))

    await expect(listener.start()).rejects.toMatchObject({ code: 'EADDRINUSE' })

    expect(closeCode(listenerSockets[listenerSockets.length - 1])).toBe(
      'ERR_SOCKET_DGRAM_NOT_RUNNING',
    )
    await listener.shutdown()
  })
})
