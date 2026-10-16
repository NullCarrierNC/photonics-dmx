import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

// The OpenDMX library bundles its own serialport copy, which is the one it opens ports through.
jest.mock('enttec-open-dmx-usb/node_modules/serialport', () => {
  const actual = jest.requireActual<typeof import('enttec-open-dmx-usb/node_modules/serialport')>(
    'enttec-open-dmx-usb/node_modules/serialport',
  )
  const { openedSerialPorts } = jest.requireActual<typeof import('../helpers/fakeSerialPort')>(
    '../helpers/fakeSerialPort',
  )
  return {
    ...actual,
    SerialPort: class extends actual.SerialPortMock {
      constructor(...args: ConstructorParameters<typeof actual.SerialPortMock>) {
        super(...args)
        openedSerialPorts.push(this)
      }
    },
  }
})

import { OpenDmxSender } from '../../senders/OpenDmxSender'
import type { SenderError } from '../../senders/BaseSender'
import { disconnect, MockBinding, openedSerialPorts, unplug } from '../helpers/fakeSerialPort'
import { waitFor } from '../helpers/waitFor'

const PORT_PATH = '/dev/tty.usbserial-OD123456'

let sender: OpenDmxSender
let errors: SenderError[]

beforeEach(async () => {
  MockBinding.createPort(PORT_PATH)
  sender = new OpenDmxSender(PORT_PATH, { dmxSpeed: 40 })
  errors = []
  sender.onSendError((error) => errors.push(error))
  await sender.start()
})

afterEach(async () => {
  await sender.stop()
  openedSerialPorts.length = 0
  MockBinding.reset()
})

describe('OpenDmxSender on the serial port', () => {
  it('reports a device unplugged mid-output once, as an error that disables the sender', async () => {
    unplug(openedSerialPorts[0])
    await waitFor(() => errors.length > 0)
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(errors).toEqual([expect.objectContaining({ senderId: 'opendmx', shouldDisable: true })])
  })

  it('reports a device the port finds gone as an error that disables the sender', async () => {
    disconnect(openedSerialPorts[0])
    await waitFor(() => errors.length > 0)

    expect(errors).toEqual([expect.objectContaining({ senderId: 'opendmx', shouldDisable: true })])
  })

  it('reports a frame the device cannot hold without disabling the sender', async () => {
    const outOfRange = { 513: 255 }

    const answers = [
      await sender.send(outOfRange),
      await sender.send(outOfRange),
      await sender.send(outOfRange),
      await sender.send({ 1: 255 }),
    ]

    expect(answers).toEqual([false, false, false, true])
    expect(errors.map((error) => error.shouldDisable)).toEqual([false, false, false])
  })
})
