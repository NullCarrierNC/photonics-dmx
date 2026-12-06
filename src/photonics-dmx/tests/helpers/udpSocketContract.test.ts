import { describe, expect, it } from '@jest/globals'
import { createSocket } from 'node:dgram'
import { FakeUdpSocket } from './fakeUdpSocket'

interface ClosableSocket {
  close(callback?: () => void): unknown
  send(msg: Buffer, port: number, address: string, callback?: (err: Error | null) => void): void
  once(event: 'close', listener: () => void): unknown
}

const NOT_RUNNING = expect.objectContaining({ code: 'ERR_SOCKET_DGRAM_NOT_RUNNING' })

describe.each<[string, () => ClosableSocket]>([
  ['a node:dgram socket', () => createSocket('udp4')],
  ['the shared fake', () => new FakeUdpSocket()],
])('%s', (_name, subject) => {
  it('throws ERR_SOCKET_DGRAM_NOT_RUNNING on a send after close', () => {
    const socket = subject()
    socket.close()

    expect(() => socket.send(Buffer.from([1]), 9, '127.0.0.1')).toThrow(NOT_RUNNING)
  })

  it('throws ERR_SOCKET_DGRAM_NOT_RUNNING on a second close', () => {
    const socket = subject()
    socket.close()

    expect(() => socket.close()).toThrow(NOT_RUNNING)
  })

  it('emits close on a later tick and runs the close callback', async () => {
    const socket = subject()
    const seen: string[] = []
    socket.once('close', () => seen.push('event'))

    const closed = new Promise<void>((resolve) => socket.close(resolve))
    seen.push('returned')
    await closed

    expect(seen).toEqual(['returned', 'event'])
  })
})
