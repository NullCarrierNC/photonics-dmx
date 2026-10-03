import { jest } from '@jest/globals'

const actual = jest.requireActual<typeof import('serialport')>('serialport')

/** The mock binding every port opens on. A suite creates its port paths here first. */
export const MockBinding = actual.SerialPortMock.binding

/**
 * Every serial port opened, oldest first. A suite mocks `serialport` with a `SerialPort` that
 * extends `SerialPortMock` and adds itself here.
 */
export const openedSerialPorts: InstanceType<typeof actual.SerialPortMock>[] = []

/** Pulls the device out from under an open port: every later write fails with EIO, as on USB. */
export function unplug(port: InstanceType<typeof actual.SerialPortMock>): void {
  const binding = port.port
  if (!binding) {
    throw new Error('The port is not open')
  }
  binding.write = () =>
    Promise.reject(Object.assign(new Error('Writing to the port failed: EIO'), { code: 'EIO' }))
}
