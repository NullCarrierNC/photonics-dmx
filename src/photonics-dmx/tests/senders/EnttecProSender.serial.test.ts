import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('serialport', () => {
  const actual = jest.requireActual<typeof import('serialport')>('serialport')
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

import { EnttecProSender } from '../../senders/EnttecProSender'
import type { SenderError } from '../../senders/BaseSender'
import { MockBinding, openedSerialPorts, unplug } from '../helpers/fakeSerialPort'
import { waitFor } from '../helpers/waitFor'

const PORT_PATH = '/dev/tty.usbserial-EN234567'

let sender: EnttecProSender

beforeEach(() => {
  MockBinding.createPort(PORT_PATH)
  sender = new EnttecProSender(PORT_PATH, { dmxSpeed: 40 })
})

afterEach(async () => {
  await sender.stop()
  openedSerialPorts.length = 0
  MockBinding.reset()
})

describe('EnttecProSender on the serial driver', () => {
  it('reports a device unplugged mid-output as an error that disables the sender', async () => {
    const errors: SenderError[] = []
    sender.onSendError((error) => errors.push(error))
    await sender.start()

    unplug(openedSerialPorts[0])
    await waitFor(() => errors.length > 0)

    expect(errors[0]).toMatchObject({ senderId: 'enttecpro', shouldDisable: true })
  })
})
