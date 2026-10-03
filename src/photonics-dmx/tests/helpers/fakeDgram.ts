import { EventEmitter } from 'node:events'

type SendCallback = (err: Error | null) => void

/** One datagram a fake socket was asked to send. */
export interface FakeSend {
  port: unknown
  address: unknown
  callback: SendCallback | undefined
}

/**
 * A UDP socket that binds and sends nowhere. Binds settle on the next turn and sends report
 * success, and a suite fails a send by calling its recorded callback with an error. Closing it
 * twice throws, as a real socket does. A suite mocks `dgram` with this as `Socket` and a
 * `createSocket` that builds one.
 */
export class FakeUdpSocket extends EventEmitter {
  bound: number | null = null
  closed = false
  readonly sends: FakeSend[] = []

  constructor(readonly options: unknown) {
    super()
    fakeSockets.push(this)
  }

  bind(...args: unknown[]): this {
    this.bound = typeof args[0] === 'number' ? args[0] : 0
    const callback = args.find((arg) => typeof arg === 'function')
    if (typeof callback === 'function') setImmediate(() => callback())
    return this
  }

  setBroadcast(): void {}

  setMulticastInterface(): void {}

  send(...args: unknown[]): void {
    const callback = args.find((arg): arg is SendCallback => typeof arg === 'function')
    // Every send overload ends port, address, callback.
    const addressAt = args.findLastIndex((arg) => typeof arg === 'string')
    this.sends.push({ port: args[addressAt - 1], address: args[addressAt], callback })
    if (callback) setImmediate(() => callback(null))
  }

  close(): this {
    if (this.closed) {
      throw Object.assign(new Error('Not running'), { code: 'ERR_SOCKET_DGRAM_NOT_RUNNING' })
    }
    this.closed = true
    return this
  }
}

/** Every fake socket created, oldest first. A suite empties it between tests. */
export const fakeSockets: FakeUdpSocket[] = []
