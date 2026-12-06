import { jest } from '@jest/globals'

const actual = jest.requireActual<typeof import('serialport')>('serialport')

/**
 * The mock binding every port opens on. A suite creates its port paths here first. The OpenDMX
 * library's own serialport copy opens on this same binding.
 */
export const MockBinding = actual.SerialPortMock.binding

/** What the helpers reach on a port opened through either serialport copy. */
export interface OpenedSerialPort {
  readonly port?: { write: (buffer: Buffer) => Promise<void> }
  _disconnected(err: Error): void
}

/**
 * Every serial port opened, oldest first. A suite mocks `serialport` with a `SerialPort` that
 * extends `SerialPortMock` and adds itself here.
 */
export const openedSerialPorts: OpenedSerialPort[] = []

/** Pulls the device out from under an open port: every later write fails with EIO, as on USB. */
export function unplug(port: OpenedSerialPort): void {
  const binding = port.port
  if (!binding) {
    throw new Error('The port is not open')
  }
  binding.write = () =>
    Promise.reject(Object.assign(new Error('Writing to the port failed: EIO'), { code: 'EIO' }))
}

/**
 * The port finds its device gone with no write failing: it closes with a disconnect error and
 * raises no error event.
 */
export function disconnect(port: OpenedSerialPort): void {
  port._disconnected(new Error('Device not configured'))
}
