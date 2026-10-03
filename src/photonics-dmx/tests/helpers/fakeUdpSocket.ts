import { EventEmitter } from 'events'
import { jest } from '@jest/globals'

/**
 * A UDP socket that closes the way node:dgram's does: the close callback runs on a later tick,
 * and closing a socket that is already closed throws ERR_SOCKET_DGRAM_NOT_RUNNING. Bind is a
 * no-op mock for a suite to script.
 */
export class FakeUdpSocket extends EventEmitter {
  private open = true
  bind = jest.fn((_port: number, _callback?: () => void): void => {})
  address = jest.fn(() => ({ address: '0.0.0.0', port: 21070, family: 'IPv4' }))
  close = jest.fn((callback?: () => void): void => {
    if (!this.open) {
      throw Object.assign(new Error('Not running'), { code: 'ERR_SOCKET_DGRAM_NOT_RUNNING' })
    }
    this.open = false
    if (callback) this.once('close', callback)
    process.nextTick(() => this.emit('close'))
  })
}
