import { EventEmitter } from 'node:events'
import { jest } from '@jest/globals'

type SendCallback = (err: Error | null) => void

/** One datagram a fake socket was asked to send. */
export interface FakeSend {
  port: unknown
  address: unknown
  callback: SendCallback | undefined
}

const notRunning = (): Error =>
  Object.assign(new Error('Not running'), { code: 'ERR_SOCKET_DGRAM_NOT_RUNNING' })

/**
 * A UDP socket that binds and sends nowhere, and closes and refuses a closed socket the way
 * node:dgram's does (udpSocketContract.test.ts holds it to a real one). Binds and sends settle on
 * the next turn, and a suite fails a send by calling its recorded callback with an error. Every
 * method is a mock a suite can script.
 */
export class FakeUdpSocket extends EventEmitter {
  bound: number | null = null
  closed = false
  readonly sends: FakeSend[] = []

  constructor(readonly options?: unknown) {
    super()
    fakeSockets.push(this)
  }

  bind = jest.fn((port?: number | (() => void), callback?: () => void): void => {
    this.bound = typeof port === 'number' ? port : 0
    const listening = typeof port === 'function' ? port : callback
    if (listening) this.once('listening', listening)
    setImmediate(() => this.emit('listening'))
  })

  address = jest.fn(() => ({ address: '0.0.0.0', port: this.bound ?? 0, family: 'IPv4' }))

  setBroadcast = jest.fn((): void => {})

  setMulticastInterface = jest.fn((address: string): void => {
    if (refusedMulticastInterfaces.has(address)) {
      throw Object.assign(new Error('setMulticastInterface EADDRNOTAVAIL'), {
        code: 'EADDRNOTAVAIL',
        syscall: 'setMulticastInterface',
      })
    }
  })

  send = jest.fn((...args: unknown[]): void => {
    if (this.closed) throw notRunning()
    const callback = args.find((arg): arg is SendCallback => typeof arg === 'function')
    // Every send overload ends port, address, callback.
    const addressAt = args.findLastIndex((arg) => typeof arg === 'string')
    this.sends.push({ port: args[addressAt - 1], address: args[addressAt], callback })
    if (callback) setImmediate(() => callback(null))
  })

  close = jest.fn((callback?: () => void): void => {
    if (this.closed) throw notRunning()
    this.closed = true
    if (callback) this.once('close', callback)
    process.nextTick(() => this.emit('close'))
  })
}

/** Every fake socket created, oldest first. A suite that reads it empties it between tests. */
export const fakeSockets: FakeUdpSocket[] = []

/**
 * Local addresses the system refuses as a multicast interface, which `setMulticastInterface` throws
 * on at once as node:dgram does. A suite that fills it empties it between tests.
 */
export const refusedMulticastInterfaces = new Set<string>()
